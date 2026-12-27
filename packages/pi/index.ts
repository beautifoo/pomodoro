import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
	type ExtensionAPI,
	type ExtensionUIContext,
	getAgentDir,
} from '@earendil-works/pi-coding-agent'
import {
	command,
	createInstance,
	DEFAULTS,
	type Host,
	type Instance,
	type Settings,
	type Stored,
	settingsFrom,
} from './core'
import { type Language, languageOf, messages } from './messages'

// The JSON of a file, or undefined if the file is missing or the module cannot read it.
const load = (path: string): Promise<unknown> =>
	readFile(path, 'utf8')
		.then(JSON.parse)
		.catch(() => undefined)

// Through a temporary file. Thus a reader cannot see a file that is not fully written.
async function save(path: string, value: unknown) {
	await writeFile(`${path}.${process.pid}`, JSON.stringify(value))
	await rename(`${path}.${process.pid}`, path)
}

// The settings of the file, the defaults if there is no file, or the problem with the file, in `language`.
async function readSettings(path: string, language: Language) {
	const text = await readFile(path, 'utf8').catch(
		(error: NodeJS.ErrnoException) => error,
	)
	if (text instanceof Error)
		return text.code === 'ENOENT'
			? DEFAULTS
			: { problems: [messages[language].unreadable(String(text.code))] }
	try {
		return settingsFrom(JSON.parse(text), language)
	} catch {
		return { problems: [messages[language].notJson] }
	}
}

// The data that core keeps across a /reload, /resume or --continue: an entry in the session. The module uses the last
// entry from all of its branches, because a pomodoro is time, not part of the conversation (a /tree back to a point
// before the check-in does not cancel it).
const KEPT = 'pomodoro'

// Pi caches this factory for each path. Thus all values are in its closure, and the module sets them again at each
// session start.
export default async function (pi: ExtensionAPI) {
	const dir = getAgentDir()
	// One timer for each person, the same for all open Pi sessions, the log of summaries after check-ins, and the tally:
	// one file for each.
	const paths = {
		timer: join(dir, 'pomodoro.json'),
		checkIns: join(dir, 'pomodoro-log.json'),
		tally: join(dir, 'pomodoro-tally.json'),
	}
	const settingsPath = join(dir, 'pomodoro-settings.json')

	let settings: Settings = DEFAULTS
	// The instance of core (lib/core) for this session, or the cause when there is no instance.
	let instance: Instance | undefined
	let off: string | undefined

	const run: Host['run'] = async ([file, ...args], timeoutMs) =>
		(await pi.exec(file, args, { timeout: timeoutMs })).stdout
	// The first language of the Mac. The module reads it one time when Pi loads the extension, before Pi shows
	// /pomodoro. Pi awaits this factory before the first session starts.
	const language = await languageOf(undefined, run)

	// The `Host` of core in Pi, with `ui` only in the terminal UI.
	const host = (ui: ExtensionUIContext | undefined): Host => ({
		now: async () => Date.now(),
		every: (ms, fn) => {
			const interval = setInterval(fn, ms)
			return () => clearInterval(interval)
		},
		load: async (key) =>
			(await load(paths[key])) as Stored[typeof key] | undefined,
		save: (key, value) => save(paths[key], value),
		run,
		// One status entry: the count, or that it is time for a break, in the warning color of the theme.
		show: (label, warning) =>
			ui?.setStatus(
				'pomodoro',
				warning === undefined ? label : ui.theme.fg('warning', warning),
			),
		// Pi has no desktop notification. The alert is the notification in the app, and the chime of core.
		notify: async (text, mark) => {
			ui?.notify(`${mark}${text}`, 'warning')
		},
		keep: (kept) => pi.appendEntry(KEPT, kept),
	})

	pi.on('session_start', async (_, ctx) => {
		instance = undefined
		off = undefined
		const read = await readSettings(settingsPath, language)
		// No timer, as in Claude Code with an incorrect setting. Claude Code gives the cause only in its debug log.
		if ('problems' in read) {
			off = messages[language].off(read.problems, settingsPath)
			ctx.ui.notify(off, 'error')
			return
		}
		settings = read
		// The clock runs where Pi shows the count: the terminal UI. It does not run with -p, --mode json or RPC.
		const isTui = ctx.mode === 'tui'
		const kept = ctx.sessionManager
			.getEntries()
			.findLast((entry) => entry.type === 'custom' && entry.customType === KEPT)
		instance = createInstance(host(isTui ? ctx.ui : undefined), {
			settings,
			remote: Boolean(process.env.SSH_CONNECTION),
			language,
			kept: kept?.type === 'custom' ? kept.data : undefined,
		})
		if (isTui) instance.start()
		// The smoke test (scripts/pi-smoke.ts) runs where the clock does not start. EVAL_POMODORO_TICK makes one tick
		// before the first prompt, on the timer that the test stored.
		else if (process.env.EVAL_POMODORO_TICK) await instance.tick()
	})

	pi.on('session_shutdown', () => {
		instance?.stop()
	})

	// Input that the person typed is also input from the person. Input that an extension sent is not.
	pi.on('input', async (e) => {
		if (e.source === 'interactive') await instance?.prompt()
	})

	// The check-in is part of a tool result of the agent, not of one that a different tool made. The agent reads it
	// during the run, and the check-in does not wait in an idle session.
	pi.on('tool_result', async (e, ctx) => {
		if (e.parentToolCallId != null) return
		const maybeNote = await instance?.maybeCheckIn()
		if (maybeNote == null) return
		const { checkIn, notice } = maybeNote
		ctx.ui.notify(notice, 'info')
		// If the hook replaces the content, the structured content is removed, unless the hook also returns it.
		return {
			content: [...e.content, { type: 'text', text: checkIn }],
			structuredContent: e.structuredContent,
		}
	})

	// A response of the agent, which can contain the summary. A response that stops before its end (an error, Escape,
	// the length limit) also gets to this hook, with only part of its text. It is not a reply, because a retry can
	// complete it.
	pi.on('message_end', async (e) => {
		const { message } = e
		if (!('role' in message) || message.role !== 'assistant') return
		if (!['stop', 'toolUse'].includes(message.stopReason)) return
		await instance?.reply(
			message.content
				.map((part) => (part.type === 'text' ? part.text : ''))
				.join('\n\n'),
		)
	})

	// Pi runs it immediately, also during a run.
	const { name, description } = command(language)
	pi.registerCommand(name, {
		description,
		// The Pi equivalent of the argument hint of Claude Code.
		getArgumentCompletions: (prefix) => {
			const items = ['today', 'quiet']
				// While Pi shows a suggestion, Enter only accepts it. Thus, a full word gets none, and one Enter runs it.
				.filter((value) => value !== prefix && value.startsWith(prefix))
				.map((value) => ({ value, label: value }))
			return items.length > 0 ? items : null
		},
		handler: async (args, ctx) => {
			ctx.ui.notify(
				(await instance?.command(args)) ?? off ?? '',
				off === undefined ? 'info' : 'error',
			)
		},
	})
}
