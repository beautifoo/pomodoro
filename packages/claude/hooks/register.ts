import type { EngineInterface, Register } from 'claude-code'
import {
	COMMAND_NAME,
	command,
	createInstance,
	type Host,
	type Instance,
	type Settings,
	type Stored,
	settingsFrom,
} from './core'
import { type Language, languageOf, messages } from './messages'

// The data that core keeps across a reload, in $.state. A reload (a /config change) starts the module again, but not
// the session. The key has the name of its value: the number that 0.6.1 also kept there. Thus a check-in does not
// occur again after an update.
const KEPT = { plugin: 'pomodoro', key: 'sentKey' } as const
const LABEL = { plugin: 'pomodoro', key: 'label' } as const

// The instance of core (lib/core) for this session, from the start of the session.
let instance: Instance | undefined
// The language of the person. The module reads it at the start of the session.
let language: Language = 'en'

// The line in the transcript that tells the person about the check-in. If an error occurs, only the line is missing.
const tellPerson = async ($: EngineInterface, text: string) => {
	try {
		await $.session.append({
			message: { type: 'system', content: [{ type: 'text', text }] },
		})
	} catch {
		// Only the line is missing.
	}
}

// The `Host` of core in Claude Code: the clock, store, processes and UI of the engine, through the `$` of the session
// start.
function host($: EngineInterface): Host {
	return {
		now: () => $.clock.now(),
		every: (ms, fn) => {
			const timer = $.clock.every(ms, fn)
			return () => timer.cancel()
		},
		load: async (key) =>
			(await $.store.get(key)) as Stored[typeof key] | undefined,
		save: (key, value) => $.store.set(key, value),
		run: async (argv, timeoutMs) =>
			(await $.process.run(argv, { cwd: '/', timeoutMs })).stdout,
		// The count is a mode label in the prompt footer. The status line (Claude Code puts ⚠ on it) shows only that it
		// is time for a break.
		show: (label, warning) => {
			void $.state.set(LABEL, label).catch(() => {})
			$.ui.status(warning)
		},
		// The toast, and the notification of the terminal if the terminal has one.
		notify: async (text, mark) => {
			$.ui.toast(`${mark}${text}`, { timeoutMs: 15_000 })
			await $.ui.notify(text, { title: 'Pomodoro' }).catch(() => {})
		},
		keep: (kept) => void $.state.set(KEPT, kept).catch(() => {}),
	}
}

// The clock runs where Claude Code shows the count: an interactive terminal session. It does not run in -p, VS Code or
// the desktop app.
async function begin(
	$: EngineInterface,
	settings: Settings,
	isInteractive: boolean,
) {
	const kept = await $.state.get(KEPT).then(
		(read) => read.value,
		() => undefined,
	)
	// ioreg sees the input of the console, not the input of an SSH session.
	const remote = Boolean(await $.env.get('SSH_CONNECTION'))
	if (instance !== undefined) return
	instance = createInstance(host($), { settings, remote, kept, language })
	if (isInteractive) instance.start()
}

export const register: Register = (on, options) => {
	// Claude Code checks the settings with plugin.json, but it passes an empty value to the module. If a problem stays,
	// the module fails to load, as with a problem that the check of Claude Code finds.
	const read = settingsFrom(options)
	if ('problems' in read) throw new Error(read.problems.join('; '))
	const settings = read
	on('session.start', async ($, e, next) => {
		// A `$` call that fails here makes Claude Code skip the hook. Thus each read has its fallback.
		const setting = await $.settings
			.read({ key: 'language' })
			.catch(() => undefined)
		language = await languageOf(setting, host($).run)
		// The module gave the rows of /config before it knew the language.
		$.ui.invalidate('config.describe')
		// `immediate`: if the person types /pomodoro quiet during a turn, it runs immediately, not at the end of the turn.
		// The turn has no effect on the command.
		await $.command
			.register({
				...command(language),
				argumentHint: 'today | quiet',
				immediate: true,
			})
			.catch(() => {})
		await begin($, settings, e.isInteractive)
		return next(e)
	})

	// The rows of /config for the two settings, in the language of the person. The key of a row is the name of the plugin
	// and the field.
	for (const field of ['sound', 'emoji'] as const)
		on('config.describe', { key: `pomodoro.${field}` }, async (_, e, next) => ({
			...(await next(e)),
			...messages[language].settings[field],
		}))

	// This hook reads the label while the engine renders. Thus the footer renders again for each new count.
	on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
		const { value } = await $.state.get(LABEL)
		return next(
			value === undefined
				? e
				: { ...e, props: { ...e.props, modes: [...e.props.modes, value] } },
		)
	})

	// A prompt that the person typed is also input from the person. A prompt from /loop, a schedule, a notification or a
	// peer is not.
	on('prompt.submit', async (_, e, next) => {
		if (e.origin.kind === 'composer') await instance?.prompt()
		return next(e)
	})

	// The check-in is part of a tool result of the main loop. Claude reads it during the turn, but the person does not.
	// The check-in does not wait in an idle session.
	on('tool.call', async ($, e, next) => {
		const ran = await next(e)
		if (e.agentId != null || ran.deny != null) return ran
		const maybeNote = await instance?.maybeCheckIn()
		if (maybeNote == null) return ran
		const { checkIn, notice } = maybeNote
		void tellPerson($, notice)
		return { ...ran, context: [...(ran.context ?? []), checkIn] }
	})

	// A response of the main loop, which can contain the summary.
	on('turn.step', async function* (_, e, next) {
		const response = yield* next(e)
		if (e.agentId == null) await instance?.reply(response.answer)
		return response
	})

	on('command.run', { command: COMMAND_NAME }, async (_, e) => ({
		text: (await instance?.command(e.args)) ?? '',
	}))
}
