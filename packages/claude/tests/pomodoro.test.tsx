import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

const T0 = 1_700_000_000_000
const MIN = 60_000

// The engine below the mod: a clock, a store, ioreg that gives `idle(now)`, the `language` setting of Claude Code (none
// by default), the notification of the terminal, and recorders. `notified` contains each banner, and `labels` contains
// each count that the mod writes for the prompt footer.
const world = (
	on: On,
	idle: (now: number) => number,
	seed?: Record<string, unknown>,
	language?: string,
) => {
	const clock = mock.clock(on, { now: T0 })
	// The store of the mod. The test can also read and write it.
	const store: Record<string, unknown> = { ...seed }
	on('store.get', (_, e) => ({ value: store[e.key] }))
	on('store.set', (_, e) => {
		store[e.key] = e.value
		return { value: undefined }
	})
	mock.env(on, {})
	const session = mock.session(on)
	const notified: string[] = []
	const status: (string | undefined)[] = []
	const labels: string[] = []
	const chimes: number[] = []
	// Each command that the mod registered, as the mod sent it.
	const registered: unknown[] = []
	// If settings.read has no result, the kit skips all of the session.start hook.
	on('settings.read', () => ({ value: { language } }))
	on('session.start', (_, e) => ({ cwd: e.cwd }))
	on('prompt.submit', (_, e) => ({ text: e.text }))
	on('tool.call', () => ({ result: {} }))
	on('command.register', (_, e) => {
		registered.push(e)
		return { value: { command: e.name } }
	})
	// The model: its next response, which `respond` sets.
	let reply = { answer: '', tools: [] as string[] }
	on('turn.step', async function* (_, e) {
		yield* []
		return {
			turnId: e.turnId,
			index: e.index,
			answer: reply.answer,
			toolUses: reply.tools.map((name) => ({ name, input: {} })),
			stopReason: reply.tools.length > 0 ? 'tool_use' : 'end_turn',
			usage: null,
		}
	})
	// A response of the main loop, or of the run of a subagent with `agentId`: its text and the tools that it calls.
	const respond = async (
		$: Engine,
		answer: string,
		tools: string[] = [],
		agentId?: string,
	) => {
		reply = { answer, tools }
		const step = $.turn.step({
			turnId: 't',
			index: 0,
			model: 'claude',
			messageCount: 1,
			agentId,
		})
		for await (const _ of step) {
		}
		return step.result
	}
	on('process.run', (_, e) => {
		if (e.argv[0] === 'afplay') chimes.push(clock.now())
		// The languages of the Mac: none.
		if (e.argv[0] === 'defaults')
			return {
				value: {
					exitCode: 0,
					stdout: '',
					stderr: '',
					isStdoutTruncated: false,
					isStderrTruncated: false,
				},
			}
		// The screen lock: the screen is always unlocked.
		const isLock = e.argv.includes('Root')
		return {
			value: {
				exitCode: 0,
				stdout: isLock
					? '"IOConsoleLocked" = No'
					: `"HIDIdleTime" = ${idle(clock.now()) * 1e6}`,
				stderr: '',
				isStdoutTruncated: false,
				isStderrTruncated: false,
			},
		}
	})
	on('ui.notify', (_, e) => {
		notified.push(e.text)
		return { value: { isSent: true, channel: 'ghostty' } }
	})
	on('ui.toast', () => ({ value: undefined }))
	on('ui.status', (_, e) => {
		status.push(e.text)
		return { value: undefined }
	})
	// Each cached result that the mod tells the engine to get again.
	const invalidated: string[] = []
	on('ui.invalidate', (_, e) => {
		invalidated.push(e.event)
		return { value: undefined }
	})
	on('state.set', { plugin: 'pomodoro', key: 'label' }, (_, e, next) => {
		labels.push(e.value)
		return next(e)
	})
	return {
		clock,
		store,
		session,
		notified,
		status,
		labels,
		chimes,
		registered,
		invalidated,
		respond,
	}
}

const start = ($: Engine) =>
	$.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

// A tool call of the main loop, or of a subagent with `agentId`. It returns `true` if the check-in came with its
// result. Not a literal: the test kit of Claude Code 2.1.304 passes `agentId`, but does not declare it.
const checked = async ($: Engine, agentId?: string) => {
	const call = { tool: 'Bash' as const, command: 'ls', agentId }
	return JSON.stringify(await $.tool.call(call)).includes('[Pomodoro] It is ')
}

// The text that /pomodoro prints for `args`.
const pomodoro = async ($: Engine, args: string) =>
	(
		await $.command.run({
			command: 'pomodoro',
			args,
			origin: { kind: 'composer' },
			presentation: { isFullscreen: false, columns: 80 },
		})
	).text

const texts = (checkIns: unknown) =>
	(checkIns as { text: string }[]).map((c) => c.text)

test('the count is a mode label in the prompt footer', async ($, on) => {
	const { clock } = world(on, () => 0)
	// It is used as the engine that renders the labels of the footer.
	on('ui.render', { component: 'SessionMode' }, ($, e) => {
		const { Text } = $.ui.resolve(e)
		return <Text>{e.props.modes.join(' & ')}</Text>
	})
	await start($)
	await clock.settle()

	const ui = await $.ui.mount({
		plugin: 'pomodoro',
		surface: 'terminal',
		component: 'SessionMode',
		props: { modes: ['focus'] },
	})
	expect((await ui.find({ type: 'Text', text: /🍅/ }))?.text).toBe(
		'focus & 🍅 1 of 4 · 0/25m',
	)
	await clock.advance(MIN)
	expect((await ui.find({ type: 'Text', text: /🍅/ }))?.text).toBe(
		'focus & 🍅 1 of 4 · 1/25m',
	)
	await ui.unmount()
})

test('the status line, which Claude Code marks ⚠, shows only while a break is due', async ($, on) => {
	let leftAt = Infinity
	const { clock, status } = world(on, (now) =>
		now >= leftAt ? now - leftAt : 0,
	)
	await start($)
	await clock.advance(24 * MIN)
	expect(status.filter((text) => text !== undefined)).toEqual([])
	await clock.advance(MIN)
	expect(status.at(-1)).toBe('🍅 25m, time for a break')

	leftAt = clock.now()
	await clock.advance(6 * MIN)
	expect(status.at(-1)).toBe(undefined)
})

test('a session with nobody at its prompt never counts: -p, VS Code, the desktop app', async ($, on) => {
	const { clock, labels } = world(on, () => 0)
	on('session.attach', (_, e) => ({ clientId: e.clientId }))
	await $.session.start({ cwd: '/', surface: null, isInteractive: false })
	await clock.advance(2 * MIN)
	expect(labels).toEqual([])

	// VS Code and the desktop app attach to a session that started headless. These two apps do not start the clock.
	await $.session.attach({ surface: 'vscode', clientId: 'vscode:default' })
	await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
	await clock.advance(MIN)
	expect(labels).toEqual([])
	expect(await checked($)).toBe(false)
})

test("the alert goes through the terminal's notification, and nothing else posts a banner", async ($, on) => {
	const { clock, notified, chimes } = world(on, () => 0)
	await start($)
	await clock.advance(25 * MIN)
	expect(notified).toEqual([
		'25 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
	])
	expect(chimes.length).toBe(1)
})

// The mod registers /pomodoro as `immediate`. Thus, if the person types it during a turn, it runs immediately and does
// not wait for the end of the turn.
test('/pomodoro is registered to run mid-turn', async ($, on) => {
	const { registered } = world(on, () => 0)
	await start($)
	expect(registered).toEqual([
		{
			name: 'pomodoro',
			description:
				'Shows the pomodoros and check-ins of today, or sets quiet on or off to stop the alerts during a meeting.',
			argumentHint: 'today | quiet',
			immediate: true,
		},
	])
})

test('/pomodoro quiet answers with what the instance says', async ($, on) => {
	world(on, () => 0)
	await start($)
	expect(await pomodoro($, 'quiet')).toStartWith(
		'Quiet is on: there are no alerts',
	)
})

// The free-text `language` setting of Claude Code comes before the language of the Mac. This test also checks the rows
// of /config for the settings of the plugin.
test('in Italian, the count, /pomodoro and /config speak Italian', async ($, on) => {
	// The result of the menu, below the result of the mod. It returns the row without changes.
	on('config.describe', (_, e) => ({
		label: e.label,
		description: e.description,
		isHidden: e.isHidden,
	}))
	const { clock, labels, registered, invalidated } = world(
		on,
		() => 0,
		undefined,
		'Italiano',
	)
	await start($)
	await clock.settle()
	expect(labels.at(-1)).toBe('🍅 1 di 4 · 0/25 min')
	expect(JSON.stringify(registered)).toContain('Mostra i pomodori')
	expect(await pomodoro($, 'today')).toBe('Oggi: ancora nessun pomodoro.')

	// /config gets the rows again when the mod knows the language.
	expect(invalidated).toEqual(['config.describe'])

	const row = {
		label: 'Chime',
		description: 'x',
		isHidden: false,
		provider: { plugin: 'pomodoro', tier: 'user' },
	} as const
	expect(
		await $.config.describe({ key: 'pomodoro.sound', ...row }),
	).toMatchObject({ label: 'Suono', isHidden: false })
	expect(
		await $.config.describe({ key: 'pomodoro.emoji', ...row }),
	).toMatchObject({ label: 'Emoji del pomodoro' })
	// A different row stays the same.
	expect(await $.config.describe({ key: 'theme', ...row })).toEqual({
		label: 'Chime',
		description: 'x',
		isHidden: false,
	})
})

// A session 26 minutes after the start of a pomodoro. The person types at its prompt, and the main loop is idle.
const due = async ($: Engine, on: On) => {
	const w = world(on, () => 0)
	await start($)
	await w.clock.advance(26 * MIN)
	return w
}

test('the check-in never waits in an idle session', async ($, on) => {
	const { session } = await due($, on)
	expect(session.appended()).toEqual([])
})

test("the check-in rides the main loop's next tool result", async ($, on) => {
	await due($, on)
	expect(await checked($)).toBe(true)
})

test('a line in the transcript tells the person the check-in went out', async ($, on) => {
	const { session } = await due($, on)
	await checked($)
	expect(JSON.stringify(session.appended())).toContain(
		'told the agent your pomodoro is up',
	)
})

// The check-in is for the main loop of Claude, and a denied call returns no result that can contain it.
test("a subagent's tool call, or one that was denied, doesn't take the check-in", async ($, on) => {
	// Below the mod, before the result that world() gives for all tool calls.
	on('tool.call', { tool: 'Write' }, () => ({ deny: 'not now' }))
	const { clock } = world(on, () => 0)
	await start($)
	await clock.advance(26 * MIN)
	expect(await checked($, 'a1')).toBe(false)
	expect(
		JSON.stringify(
			await $.tool.call({ tool: 'Write', file_path: '/a', content: '' }),
		),
	).not.toContain('[Pomodoro]')
	expect(await checked($)).toBe(true)
})

test('a reload does not repeat the check-in the session was given', async ($, on) => {
	// One minute after the pomodoro is up. The mod gave the check-in for this pomodoro before it reloaded (a /config
	// change). The number in sentKey is also the value that 0.6.1 kept there. Thus a check-in does not occur again after
	// an update.
	const { clock } = world(on, () => 0, {
		timer: {
			blockStart: T0 - 26 * MIN,
			seenAt: T0 - 30_000,
			alertedAt: T0 - MIN,
			lastInput: T0,
		},
	})
	on('state.get', { plugin: 'pomodoro', key: 'sentKey' }, () => ({
		value: { value: T0 - MIN, version: 1 },
	}))
	await start($)
	await clock.settle()
	expect(await checked($)).toBe(false)
})

// The mod keeps it by the end time of its pomodoro.
test('the check-in given is kept for the next reload', async ($, on) => {
	const sent: number[] = []
	on('state.set', { plugin: 'pomodoro', key: 'sentKey' }, (_, e) => {
		sent.push(e.value)
		return { value: { isSet: true, version: 2 } }
	})
	await due($, on)
	await checked($)
	expect(sent).toEqual([T0 + 25 * MIN])
})

// A removed setting gets to the plugin as it was in settings.json: not checked, and all types are possible.
test(
	'a removed setting left in settings.json is ignored',
	{ options: { workMinutes: 0, moveSeconds: 'abc' } },
	async ($, on) => {
		const { clock, labels } = world(on, () => 0)
		await start($)
		await clock.settle()
		expect(labels.at(-1)).toBe('🍅 1 of 4 · 0/25m')
	},
)

// Core makes the decisions about the tomato. The plugin only passes the option to core.
test(
	'without the emoji, the footer says pomodoro',
	{ options: { emoji: false } },
	async ($, on) => {
		const { clock, labels } = world(on, () => 0)
		await start($)
		await clock.settle()
		expect(labels.at(-1)).toBe('pomodoro 1 of 4 · 0/25m')
	},
)

// The mod does not log the summary of a subagent. It logs the summary of the main loop, which the main loop gives
// during a task together with a tool call.
test("the check-in's summary is logged from the main loop's reply, not a subagent's", async ($, on) => {
	const { store, respond } = await due($, on)
	await checked($)
	await respond($, 'Pomodoro: the subagent.', [], 'a1')
	await respond($, 'Wrote step2.\n\nPomodoro: on the goal.', ['Write'])
	expect(texts(store.checkIns)).toEqual(['Pomodoro: on the goal.'])
})

test("the main loop's tool calls don't hold off a break", async ($, on) => {
	// No input from the start.
	const { clock, labels } = world(on, (now) => now - T0)
	await start($)
	// The tool calls of the main loop, one tool call each 30 seconds: after 3 minutes, a break.
	for (let i = 0; i < 7; i++) {
		await clock.advance(30_000)
		await checked($)
	}
	expect(labels.at(-1)).toBe('🍅 on a break')
})

test("the person's own prompt ends a break", async ($, on) => {
	// No input from the start.
	const { clock, labels } = world(on, (now) => now - T0)
	await start($)
	await clock.advance(4 * MIN)
	expect(labels.at(-1)).toBe('🍅 on a break')
	await $.prompt.submit({
		text: 'Go on.',
		wait: false,
		origin: { kind: 'composer' },
	})
	// The person is at the prompt again.
	await clock.advance(MIN)
	expect(labels.at(-1)).toBe('🍅 1 of 4 · 1/25m')
})
