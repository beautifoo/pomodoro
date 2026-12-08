// Runs Pi with the extension and a scripted model on localhost. Pi uses a stored timer with a pomodoro that is up, and
// commands that replace the macOS commands that its tick runs. The script fails if one of these conditions is not
// correct:
// - The tick before the first prompt prepares the check-in and gives an alert through these commands.
// - The check-in is part of the first tool result, and it gets to the model only one time.
// - The extension logs the summary that the model then gives.
// - A second run that continues that session does not get the check-in of the same pomodoro again.
// - With a settings file that is not correct, there is no tick.
// The script also fails on an extension error. There is no login. Thus CI runs it on each Pi that it checks.
// Usage: bun scripts/pi-smoke.ts (after bun run build)
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
	CHIME,
	type CheckIn,
	IOREG,
	LOCK,
	MINUTE,
	type Timer,
} from '../lib/core'

const pi = resolve('packages/pi/node_modules/@earendil-works/pi-coding-agent')
const { version, bin } = await Bun.file(`${pi}/package.json`).json()

// Commands that replace ioreg and afplay, first on the PATH of Pi. Each command records its arguments. After one
// second, ioreg tells Pi that there is no idle time and that the screen is unlocked. The macOS ioreg can also be this
// slow. Thus all computers run the same test. Also, the first tool result occurs before a tick that Pi does not wait
// for. The test makes no sound and shows no alert.
const fakes = await mkdtemp(join(tmpdir(), 'pi-smoke-fakes-'))
for (const name of ['ioreg', 'afplay'])
	await writeFile(
		join(fakes, name),
		`#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.POMODORO_SMOKE_CALLS, JSON.stringify(['${name}', ...process.argv.slice(2)]) + '\\n')
if ('${name}' === 'ioreg') setTimeout(() => console.log('"HIDIdleTime" = 0\\n"IOConsoleLocked" = No'), 1_000)
`,
		{ mode: 0o755 },
	)
// In an SSH session, the tick does not run ioreg.
const { SSH_CONNECTION: _, ...env } = process.env

// The prompt, and the replies of the model: it writes a.txt, then b.txt, then gives a summary. The number of tool
// results that the model got selects the reply.
const PROMPT = 'Write a.txt, then b.txt.'
const replies = [
	{ tool: { name: 'write', arguments: { path: 'a.txt', content: '1' } } },
	{ tool: { name: 'write', arguments: { path: 'b.txt', content: '2' } } },
	{ text: 'Pomodoro: wrote a.txt and b.txt.\n\nDone.' },
]
const chunk = (body: object) =>
	`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'smoke', ...body })}\n\n`
// Each request of this run after a tool result: the messages of the run by role, with * on the messages that contain
// text from the extension.
let seen: string[] = []
const server = Bun.serve({
	port: 0,
	async fetch(request) {
		const { messages } = (await request.json()) as {
			messages: { role: string; content: unknown }[]
		}
		// The messages of this run: the messages after the last prompt, because a continued session also sends the messages
		// of the previous run.
		const run = messages.slice(
			messages.findLastIndex((m) =>
				JSON.stringify(m.content).includes(PROMPT),
			) + 1,
		)
		const results = run.filter((m) => m.role === 'tool')
		if (results.length > 0)
			seen.push(
				run
					.map(
						(m) =>
							`${m.role}${JSON.stringify(m.content).includes('[Pomodoro]') ? '*' : ''}`,
					)
					.join(' '),
			)
		const reply = replies[Math.min(results.length, replies.length - 1)]
		const delta = reply?.tool
			? {
					role: 'assistant',
					tool_calls: [
						{
							index: 0,
							id: `call_${results.length}`,
							type: 'function',
							function: {
								name: reply.tool.name,
								arguments: JSON.stringify(reply.tool.arguments),
							},
						},
					],
				}
			: { role: 'assistant', content: reply?.text }
		return new Response(
			chunk({ choices: [{ index: 0, delta, finish_reason: null }] }) +
				chunk({
					choices: [
						{
							index: 0,
							delta: {},
							finish_reason: reply?.tool ? 'tool_calls' : 'stop',
						},
					],
				}) +
				chunk({
					choices: [],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				}) +
				'data: [DONE]\n\n',
			{ headers: { 'content-type': 'text/event-stream' } },
		)
	},
})

// The folders of a run: the agent dir of Pi, where Pi also stores the session, and the folder where Pi runs.
type Dirs = { agentDir: string; workDir: string }
const clean = ({ agentDir, workDir }: Dirs) =>
	Promise.all([
		rm(agentDir, { recursive: true, force: true }),
		rm(workDir, { recursive: true, force: true }),
	])

// One run of Pi in new folders, with a settings file that `settings` makes. Or one run that continues the session of
// an `earlier` run, in its folders and on the timer from that run. It returns three parts. The first part gives the
// contents of `seen`, if the tick of Pi stored the timer and if it gave an alert. It also gives the logged summaries,
// the calls of the replacement commands and if an extension threw. The second part is the stderr of Pi. The third part
// is the folders.
async function run(
	settings?: (path: string) => Promise<unknown>,
	earlier?: Dirs,
) {
	seen = []
	const dirs = earlier ?? {
		agentDir: await mkdtemp(join(tmpdir(), 'pi-smoke-agent-')),
		workDir: await mkdtemp(join(tmpdir(), 'pi-smoke-work-')),
	}
	const { agentDir, workDir } = dirs
	const timerPath = join(agentDir, 'pomodoro.json')
	const calls = join(agentDir, 'calls')
	await rm(calls, { force: true })
	// By default, a pomodoro that is up at this time, with no alert before this: a tick prepares the check-in, and gives
	// an alert.
	if (earlier === undefined) {
		const now = Date.now()
		const seeded: Timer = {
			blockStart: now - 25 * MINUTE,
			seenAt: now,
			alertedAt: 0,
		}
		await writeFile(timerPath, JSON.stringify(seeded))
	}
	const before: Timer = JSON.parse(await readFile(timerPath, 'utf8'))
	await settings?.(join(agentDir, 'pomodoro-settings.json'))
	await writeFile(
		join(agentDir, 'models.json'),
		JSON.stringify({
			providers: {
				smoke: {
					baseUrl: `http://127.0.0.1:${server.port}/v1`,
					api: 'openai-completions',
					apiKey: 'smoke',
					models: [
						{
							id: 'smoke',
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		}),
	)
	// Spawned, not run synchronously: this process serves the requests of the model at the same time.
	const child = Bun.spawn(
		[
			'node',
			join(pi, typeof bin === 'string' ? bin : bin.pi),
			'--mode',
			'json',
			'-p',
			'--session-dir',
			join(agentDir, 'sessions'),
			...(earlier === undefined ? [] : ['--continue']),
			'-ne',
			'-nc',
			'-e',
			resolve('packages/pi'),
			'--tools',
			'read,write',
			'--model',
			'smoke/smoke',
			PROMPT,
		],
		{
			cwd: workDir,
			env: {
				...env,
				PATH: `${fakes}:${process.env.PATH}`,
				PI_CODING_AGENT_DIR: agentDir,
				EVAL_POMODORO_TICK: '1',
				POMODORO_SMOKE_CALLS: calls,
			},
			stdout: 'ignore',
			stderr: 'pipe',
		},
	)
	const timeout = setTimeout(() => child.kill(), 60_000)
	const stderr = await new Response(child.stderr).text()
	await child.exited
	clearTimeout(timeout)
	const timer: Timer = JSON.parse(await readFile(timerPath, 'utf8'))
	const log: CheckIn[] = await readFile(
		join(agentDir, 'pomodoro-log.json'),
		'utf8',
	).then(JSON.parse, () => [])
	const called: string[][] = await readFile(calls, 'utf8').then(
		(text) =>
			text
				.split('\n')
				.filter(Boolean)
				.map((line) => JSON.parse(line)),
		() => [],
	)
	return {
		got: {
			seen,
			ticked: timer.seenAt !== before.seenAt,
			alerted: timer.alertedAt !== before.alertedAt,
			logged: log.map((c) => c.text),
			calls: called,
			crashed: stderr.includes('Extension error'),
		},
		stderr,
		dirs,
	}
}

// A settings file that contains `text`.
const file = (text: string) => (path: string) => writeFile(path, text)
const off = {
	seen: ['assistant tool', 'assistant tool assistant tool'],
	ticked: false,
	alerted: false,
	logged: [],
	calls: [],
	crashed: false,
}
// Each run uses new folders, but the run that continues the run before it uses the folders of that run. The folders of
// a run stay until the script checks the next run.
let earlier: Dirs | undefined
for (const [settings, expected, what] of [
	[
		undefined,
		{
			seen: ['assistant tool*', 'assistant tool* assistant tool'],
			ticked: true,
			alerted: true,
			logged: ['Pomodoro: wrote a.txt and b.txt.'],
			calls: [IOREG, LOCK, CHIME],
			crashed: false,
		},
		'the check-in came due with a tick that alerted, rode the first tool result, reached the model once, and its summary was logged',
	],
	// The same pomodoro, some seconds after the first run: the tick prepares its check-in again, but does not give an
	// alert again. The check-in that the session kept prevents it.
	[
		'continue',
		{
			seen: ['assistant tool', 'assistant tool assistant tool'],
			ticked: true,
			alerted: false,
			logged: ['Pomodoro: wrote a.txt and b.txt.'],
			calls: [IOREG, LOCK],
			crashed: false,
		},
		"the check-in wasn't given again in a run that continued the session that got it",
	],
	[
		file('{ "sound": "yes" }'),
		off,
		'the check-in stayed off with a sound that is not a boolean',
	],
	[
		file('{ "workMinutes": 50'),
		off,
		'the check-in stayed off with a broken file',
	],
	[
		(path: string) => mkdir(path),
		off,
		"the check-in stayed off with a settings file it can't read",
	],
] as const) {
	const { got, stderr, dirs } =
		settings === 'continue'
			? await run(undefined, earlier)
			: await run(settings)
	if (JSON.stringify(got) !== JSON.stringify(expected)) {
		console.error(
			`Pi ${version} (${what}): ${JSON.stringify(got)}, not ${JSON.stringify(expected)}.\n${stderr}`,
		)
		await rm(fakes, { recursive: true, force: true })
		await clean(dirs)
		if (earlier !== undefined && earlier !== dirs) await clean(earlier)
		process.exit(1)
	}
	console.log(`Pi ${version}: ${what}.`)
	if (earlier !== undefined && earlier !== dirs) await clean(earlier)
	earlier = dirs
}
if (earlier !== undefined) await clean(earlier)
await rm(fakes, { recursive: true, force: true })
server.stop(true)
