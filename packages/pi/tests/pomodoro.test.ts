// The extension in a session of Pi, in the process of the test. Pi starts the extension, sends it the events and keeps
// its entries. The test replaces only the parts around Pi: the model, the terminal UI, the macOS commands and the clock.
import { afterAll, expect, mock, setSystemTime, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from '@earendil-works/pi-ai'
import {
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionUIContext,
	type PromptOptions,
	SessionManager,
	type ToolResultEvent,
} from '@earendil-works/pi-coding-agent'
import { MINUTE } from '../core'

const home = await mkdtemp(join(tmpdir(), 'pi-pomodoro-'))
// Before the import: if the extension reads the folder too early, it does not get the timer of the person who runs the
// test.
process.env.PI_CODING_AGENT_DIR = home
const { default: extension } = await import('../index')

// Local time, because /pomodoro shows local time.
const NOON = new Date(2026, 5, 10, 12).getTime()

// The clocks that run: the function that makes a tick, and the time between two ticks. The test does not use the fake
// timers of Bun. They also replace the timers of Pi, and in Bun 1.3 they stop the time limit of a test.
const clocks = new Map<() => void, number>()
spyOn(globalThis, 'setInterval').mockImplementation(((
	tick: () => void,
	ms: number,
) => {
	clocks.set(tick, ms)
	return tick
}) as unknown as typeof setInterval)
spyOn(globalThis, 'clearInterval').mockImplementation(((tick: () => void) =>
	clocks.delete(tick)) as unknown as typeof clearInterval)

// The model that Pi has for tests. It gives the replies of the test in sequence.
const faux = fauxProvider()

afterAll(async () => {
	mock.restore()
	setSystemTime()
	await rm(home, { recursive: true })
})

interface Options {
	// The folder of Pi. If there is no `dir`, a new folder.
	dir?: string
	// If the second pomodoro of the day is up at this time. If not, `open` stores no timer.
	isUp?: boolean
	isRemote?: boolean
	languages?: string
	mode?: 'tui' | 'rpc' | 'json' | 'print'
	// Adds a file or a folder to the folder of Pi before the session starts.
	prepare?: (dir: string) => Promise<unknown>
	// The session that Pi continues. If there is none, a new session.
	sessionManager?: SessionManager
}

const SETTINGS = 'pomodoro-settings.json'
const file = (name: string, text: string) => (dir: string) =>
	writeFile(join(dir, name), text)

// A session with the extension, after the first tick if its clock runs.
const open = async ({
	dir: shared,
	isUp = false,
	isRemote = false,
	languages = '"en-US"',
	mode = 'tui',
	prepare,
	sessionManager = SessionManager.inMemory(home),
}: Options = {}) => {
	setSystemTime(NOON)
	clocks.clear()
	const dir = shared ?? (await mkdtemp(join(home, 'agent-')))
	process.env.PI_CODING_AGENT_DIR = dir
	process.env.SSH_CONNECTION = isRemote ? '192.0.2.1 50000 192.0.2.2 22' : ''
	if (isUp) {
		const at = NOON - 40 * MINUTE
		for (const [name, value] of Object.entries({
			'pomodoro.json': { blockStart: NOON - 25 * MINUTE, seenAt: NOON },
			'pomodoro-tally.json': [{ at, kind: 'pomodoro' }],
			'pomodoro-log.json': [{ at, text: 'Pomodoro: started.' }],
		}))
			await file(name, JSON.stringify(value))(dir)
	}
	await prepare?.(dir)

	const footer: string[] = []
	const notified: string[] = []
	const runs: [argv: string[], timeoutMs?: number][] = []
	const results: ToolResultEvent[] = []

	const resourceLoader = new DefaultResourceLoader({
		cwd: home,
		agentDir: dir,
		// If not, Pi also reads the skills in the home folder.
		noSkills: true,
		extensionFactories: [
			(pi) =>
				extension({
					...pi,
					// Each command prints the languages of the Mac, input at this time, and an unlocked screen.
					exec: async (command, args, options) => {
						runs.push([[command, ...args], options?.timeout])
						return {
							stdout: `(${languages}) "HIDIdleTime" = 0 "IOConsoleLocked" = No`,
							stderr: '',
							code: 0,
							killed: false,
							truncated: false,
						}
					},
				}),
			// A second extension, with the model and its tools. It gets each tool result as the first extension leaves it.
			(pi) => {
				pi.registerProvider(faux.provider)
				const tool = { label: 'A tool', description: 'A tool', parameters: {} }
				pi.registerTool({
					...tool,
					name: 'probe',
					execute: async () => ({
						content: [
							{ type: 'text', text: 'the result' },
							{ type: 'image', data: '', mimeType: 'image/png' },
						],
						structuredContent: { ok: true },
						details: {},
					}),
				})
				pi.registerTool({
					...tool,
					name: 'outer',
					execute: async (_id, _params, _signal, _update, ctx) =>
						(await ctx.executeTool('probe', {})).result,
				})
				pi.on('tool_result', (e) => void results.push(e))
			},
		],
	})
	await resourceLoader.reload()
	const { errors, extensions } = resourceLoader.getExtensions()
	const [unloaded] = errors
	if (unloaded) throw new Error(unloaded.error)
	const [pomodoro] = extensions

	const { session } = await createAgentSession({
		model: faux.getModel(),
		resourceLoader,
		sessionManager,
	})
	await session.bindExtensions({
		mode,
		// Pi catches an error that this function throws during a run. A promise that rejects makes the test fail.
		onError: ({ event, error }) =>
			void Promise.reject(new Error(`${event}: ${error}`)),
		uiContext: {
			setStatus: (key: string, text: string) =>
				key === 'pomodoro' && footer.push(text),
			notify: (text: string, type: string) => notified.push(`${type}: ${text}`),
			theme: { fg: (color: string, text: string) => `<${color}>${text}` },
		} as unknown as ExtensionUIContext,
	})
	// Waits for an effect of a tick, not for a time.
	const until = async (isDone: () => boolean) => {
		while (!isDone()) await setImmediate()
	}
	// Here, the last effect of a tick is the alert, and its chime starts immediately. With no alert, it is the count.
	if (clocks.size > 0) await until(() => (isUp ? notified : footer).length > 0)

	// Does `act`, which starts a tick, and waits for the count from that tick.
	const ticked = async (act: () => unknown) => {
		const shown = footer.length
		await act()
		await until(() => footer.length > shown)
	}
	return {
		dir,
		footer,
		notified,
		runs,
		results,
		command: pomodoro?.commands.get('pomodoro'),
		// A prompt, and the replies of the model to it.
		prompt: async (
			text: string,
			script: AssistantMessage[] = [],
			options?: PromptOptions,
		) => {
			faux.setResponses([...script, fauxAssistantMessage('')])
			await session.prompt(text, options)
		},
		tick: () =>
			ticked(() => {
				setSystemTime(NOON + MINUTE)
				for (const tick of clocks.keys()) tick()
			}),
		reload: () => ticked(() => session.reload()),
	}
}

const call = (tool: string) =>
	fauxAssistantMessage(fauxToolCall(tool, {}), { stopReason: 'toolUse' })
const hasCheckIn = ({ content }: ToolResultEvent) =>
	JSON.stringify(content).includes('[Pomodoro]')

test('the footer shows the count', async () => {
	const { footer } = await open()
	expect(footer).toEqual(['🍅 1 of 4 · 0/25m'])
})

test('the count starts again if the timer file is damaged', async () => {
	const { footer } = await open({ prepare: file('pomodoro.json', '{') })
	expect(footer).toEqual(['🍅 1 of 4 · 0/25m'])
})

test('the footer shows that it is time for a break in the warning color', async () => {
	const { footer } = await open({ isUp: true })
	expect(footer).toEqual(['<warning>🍅 25m, time for a break'])
})

test('the commands that read data have a time limit', async () => {
	const { runs } = await open({ isUp: true })
	expect(runs).toEqual([
		[['defaults', 'read', '-g', 'AppleLanguages'], 5_000],
		[['ioreg', '-r', '-c', 'IOHIDSystem', '-d', '1'], 5_000],
		[['ioreg', '-n', 'Root', '-d', '1'], 5_000],
		[['afplay', '/System/Library/Sounds/Glass.aiff'], undefined],
	])
})

test('the text is in the first language of the Mac', async () => {
	const { command, footer } = await open({ languages: '"it-IT", "en-US"' })
	expect([...footer, command?.description]).toEqual([
		'🍅 1 di 4 · 0/25 min',
		expect.stringContaining('Mostra'),
	])
})

test('after a /reload, one clock runs, with a tick each 10 seconds', async () => {
	const { reload } = await open()
	await reload()
	expect([...clocks.values()]).toEqual([10_000])
})

test.each(['rpc', 'json', 'print'] as const)(
	'no tick runs in the %s mode',
	async (mode) => {
		const { prompt, runs } = await open({ mode })
		await prompt('go', [call('probe')])
		expect(runs).toEqual([
			[['defaults', 'read', '-g', 'AppleLanguages'], 5_000],
		])
	},
)

test.each([
	// The terminal UI gives no source.
	[{}, '🍅 1 of 4 · 1/25m'],
	[{ source: 'rpc' }, '🍅 on a break'],
	[{ source: 'extension' }, '🍅 on a break'],
] as const)(
	'over SSH, the tick after a prompt with the options %j shows %s',
	async (options, count) => {
		const { footer, prompt, tick } = await open({ isRemote: true })
		await prompt('go', [], options)
		await tick()
		expect(footer.at(-1)).toBe(count)
	},
)

test('the check-in comes after the other parts of a tool result', async () => {
	const { prompt, results } = await open({ isUp: true })
	await prompt('go', [call('probe')])
	expect(results).toMatchObject([
		{
			content: [
				{ text: 'the result' },
				{ type: 'image' },
				{ text: expect.stringContaining('[Pomodoro] It is 25 minutes') },
			],
			structuredContent: { ok: true },
		},
	])
})

test('a tool result that a different tool made does not get the check-in', async () => {
	const { prompt, results } = await open({ isUp: true })
	await prompt('go', [call('outer')])
	expect(results.map(hasCheckIn)).toEqual([false, true])
})

test('the terminal UI shows the alert, then a line about the check-in', async () => {
	const { notified, prompt } = await open({ isUp: true })
	await prompt('go', [call('probe')])
	expect(notified).toEqual([
		'warning: 🍅 25 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
		'info: 🍅 Pomodoro: told the agent your pomodoro is up.',
	])
})

test('after a /reload, the check-in of the same pomodoro does not come again', async () => {
	const { prompt, reload, results } = await open({ isUp: true })
	await prompt('go', [call('probe')])
	await reload()
	await prompt('go', [call('probe')])
	expect(results.map(hasCheckIn)).toEqual([true, false])
})

test('after a --continue, the last check-in of the session does not come again', async () => {
	const sessionManager = SessionManager.inMemory(home)
	sessionManager.appendCustomEntry('pomodoro', NOON - 40 * MINUTE)
	sessionManager.appendCustomEntry('pomodoro', NOON)
	sessionManager.appendCustomEntry('different', 0)
	// As after a /tree back to the start.
	sessionManager.resetLeaf()
	const { prompt, results } = await open({ isUp: true, sessionManager })
	await prompt('go', [call('probe')])
	expect(results.map(hasCheckIn)).toEqual([false])
})

const TODAY =
	'info: Today: 🍅 2 pomodoros (yesterday 0), 0 long breaks, 0 late breaks, longest 25m\n11:20  Pomodoro: started.'

test.each([
	['stop', `${TODAY}\n12:00  Pomodoro: done.`],
	['toolUse', `${TODAY}\n12:00  Pomodoro: done.`],
	['length', TODAY],
	['error', TODAY],
	['aborted', TODAY],
	['deferred', TODAY],
] as const)(
	'/pomodoro shows a summary only from a complete response: %s',
	async (stopReason, today) => {
		const { notified, prompt } = await open({ isUp: true })
		const response = [
			fauxThinking('A thought.'),
			fauxText('Some text.'),
			fauxText('Pomodoro: done.'),
			fauxToolCall('probe', {}),
		]
		await prompt('go', [
			call('probe'),
			fauxAssistantMessage(response, { stopReason }),
		])
		await prompt('/pomodoro')
		expect(notified.at(-1)).toBe(today)
	},
)

test('/pomodoro quiet starts quiet in all open sessions', async () => {
	const first = await open()
	const second = await open({ dir: first.dir })
	await first.prompt('/pomodoro quiet')
	await second.tick()
	expect([first.footer.at(-1), second.footer.at(-1)]).toEqual([
		'🍅 quiet · 1 of 4 · 0/25m',
		'🍅 quiet · 1 of 4 · 1/25m',
	])
})

test.each([
	['t', 'today'],
	['q', 'quiet'],
])('/pomodoro suggests for %s only %s', async (text, value) => {
	const { command } = await open()
	expect(await command?.getArgumentCompletions?.(text)).toEqual([
		{ value, label: value },
	])
})

test.each(['today', 'quiet'])(
	'/pomodoro suggests nothing for the full word %s',
	async (word) => {
		const { command } = await open()
		expect(await command?.getArgumentCompletions?.(word)).toBeNull()
	},
)

test('the settings file removes the tomato from the alert', async () => {
	const { notified } = await open({
		isUp: true,
		prepare: file(SETTINGS, '{ "emoji": false }'),
	})
	expect(notified).toEqual([expect.stringContaining('warning: 25 minutes')])
})

test.each([
	['sound deve essere true o false', file(SETTINGS, '{ "sound": "yes" }')],
	['il file non è un JSON valido', file(SETTINGS, '{ "sound": false')],
	[
		'il file non si può leggere (EISDIR)',
		(dir: string) => mkdir(join(dir, SETTINGS)),
	],
] as const)(
	'at the start and at /pomodoro, an error tells why the timer is off: %s',
	async (problem, prepare) => {
		const { dir, notified, prompt } = await open({
			languages: '"it-IT"',
			prepare,
		})
		await prompt('/pomodoro')
		const error = `error: Pomodoro è disattivato: ${problem} (${join(dir, SETTINGS)}).`
		expect(notified).toEqual([error, error])
	},
)
