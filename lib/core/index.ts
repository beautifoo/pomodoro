import { type Language, messages } from './messages'
import { onBreak, quietToggled, type Timer, working } from './timer'

export type { Timer } from './timer'

// The sequence of pomodoros and breaks that the two pomodoro plugins use. Each agent makes an instance for each session
// (createInstance) with a host for the I/O, and passes the session events to it. The code for a task that only one
// agent does stays in the code of that agent (docs/adr/0001). In this module, pure functions calculate the sequence:
// each function tells which steps to do, and the instance does them.

// The summary that the agent writes at a check-in. The log keeps it for /pomodoro today.
export interface CheckIn {
	at: number
	text: string
}
// An entry of the tally that /pomodoro today counts. A pomodoro entry has the end of its 25 minutes. A break entry has
// the time when the person was back, the time away (`ms`) and the time between the two breaks (`runMs`).
export type TallyEntry =
	| { at: number; kind: 'pomodoro' }
	| { at: number; kind: 'break'; ms: number; runMs: number }
// The plugin.json file of the Claude plugin has the same default values.
export const DEFAULTS = { sound: true, emoji: true }
export type Settings = Readonly<typeof DEFAULTS>

// The settings from the JSON of a file or the options of Claude Code, with default values for missing or empty keys. If
// a value is incorrect, the function gives the problems in `language`, from the same check that Claude Code does on
// plugin options. Then Claude Code and Pi do not run the timer. The function ignores other keys, for example the time
// settings of a previous version.
export function settingsFrom(
	json: unknown,
	language: Language = 'en',
): Settings | { problems: string[] } {
	const text = messages[language]
	if (typeof json !== 'object' || json === null || Array.isArray(json))
		return { problems: [text.notObject] }
	const file = json as Record<string, unknown>
	const settings: Record<string, unknown> = { ...DEFAULTS }
	const problems: string[] = []
	for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
		const value = file[key]
		// Claude Code does not check an empty value, but passes it to the plugin.
		if (value === undefined || value === '') continue
		if (typeof value !== 'boolean') problems.push(text.notBoolean(key))
		else settings[key] = value
	}
	return problems.length > 0 ? { problems } : (settings as Settings)
}

// The data of one session only. The last input of the person (undefined: no idle time or prompt at this time). If the
// last tick saw input of the person. The time from which the screen is locked, from the first tick that saw the lock.
// The check-in to send at this time, and the last check-in that the session sent. If the session waits for the summary
// that the check-in told the agent to write.
interface State {
	lastInput?: number
	// The time of the last tick of this session.
	tickAt?: number
	// The time of the input that the last tick saw, if the tick saw input.
	inputAt?: number
	lockedSince?: number
	due?: { key: number; text: string }
	sentKey?: number
	awaitingSummary: boolean
}

// A tick, with the stored timer, if the screen is locked, and the input idle time of macOS (undefined: no idle time,
// for example not on macOS or through SSH).
interface Tick {
	now: number
	timer: Timer
	isLocked: boolean
	idleMs?: number
}

// An effect of a tick. A tick gives its effects in the sequence in which the instance must do them.
type Effect =
	// Store the shared timer.
	| { type: 'persist'; timer: Timer }
	// The count, and the warning while it is time for a break.
	| { type: 'show'; label: string; warning?: string }
	| { type: 'alert'; text: string; mark: string; sound: boolean }
	// Add these to the tally.
	| { type: 'tally'; entries: TallyEntry[] }

export const MINUTE = 60_000
// The length of a pomodoro. The time away for a break, and for a long break. The number of pomodoros in a set. The time
// after which the alert comes again. The time away after which the alert does not come.
const POMODORO = 25 * MINUTE
const SHORT_BREAK = 3 * MINUTE
const LONG_BREAK = 15 * MINUTE
const SET = 4
const REPEAT = 5 * MINUTE
const AWAY = 2 * MINUTE
// The time between two ticks of the instance. It is sufficiently short that the ticks find a break of 3 minutes and
// some seconds.
export const TICK = 10_000
// The first minute of the day before the day of `at`, in local time. The log and the tally keep the entries from this
// time, for the count of yesterday. It is not 2 days before `at`, because then the entries do not include one hour of
// yesterday after a day of 25 hours.
const yesterdayStart = (at: number) => {
	const date = new Date(at)
	date.setHours(0, 0, 0, 0)
	return date.setDate(date.getDate() - 1)
}

const initial = { awaitingSummary: false } as const satisfies State

// The command that prints the input idle time of macOS (about 22 ms), and the function that reads that time from its
// output (undefined: no idle time, for example not on macOS).
export const IOREG = ['ioreg', '-r', '-c', 'IOHIDSystem', '-d', '1']
function ioregIdleMs(stdout: string) {
	const ns = stdout.match(/"HIDIdleTime" = (\d+)/)?.[1]
	return ns === undefined ? undefined : Number(ns) / 1e6
}

// The command that tells if the screen is locked (about 24 ms), in its "IOConsoleLocked" key. Apple gives no
// information about this key.
export const LOCK = ['ioreg', '-n', 'Root', '-d', '1']

// The chime of an alert (macOS).
export const CHIME = ['afplay', '/System/Library/Sounds/Glass.aiff']

// /pomodoro, the command that an instance runs, and how the agent shows the command in the language of the person.
export const COMMAND_NAME = 'pomodoro'
export const command = (language: Language) => ({
	name: COMMAND_NAME,
	description: messages[language].description,
})

// The data that all sessions of the agent read and write: the timer, the log of summaries, and the tally.
export interface Stored {
	timer: Timer
	checkIns: CheckIn[]
	tally: TallyEntry[]
}

// The functions that an agent gives an instance for its I/O. Each function is general: the code for a task that only
// one agent does stays in the code of that agent.
export interface Host {
	now: () => Promise<number>
	// Calls `fn` at intervals of `ms`, and returns a function that cancels the calls.
	every: (ms: number, fn: () => void) => () => void
	// The value that the store keeps for `key` (undefined: no value at this time).
	// ponytail: read-then-write. If two sessions write a key at the same time, the store can keep only one of the two
	// writes (the same alert two times, no record of a pomodoro or a summary, or a change to quiet that is not saved). An
	// atomic update in the store prevents this problem
	load: <K extends keyof Stored>(key: K) => Promise<Stored[K] | undefined>
	save: <K extends keyof Stored>(key: K, value: Stored[K]) => Promise<void>
	// The output of a command. If the command cannot run, an error or '', and core sees no difference between the two.
	run: (argv: readonly string[], timeoutMs?: number) => Promise<string>
	// The count, and the warning while it is time for a break.
	show: (label: string, warning?: string) => void
	// The alert of the agent.
	notify: (text: string, mark: string) => Promise<void>
	// The value that the session keeps across a reload, to give to createInstance after the reload.
	keep: (kept: Kept) => void
}

// The pomodoro of the check-in that the session got. After a reload, the session does not wait for a summary.
export type Kept = number

// The check-in for the agent, and the line that tells the person.
interface CheckInNote {
	checkIn: string
	notice: string
}
type MaybeCheckInNote = CheckInNote | null

// The instance of one session. Each agent passes the session events to it.
export type Instance = {
	// The clock: only where the agent shows the count.
	start: () => void
	stop: () => void
	// One tick immediately, the same as a tick of the clock.
	tick: () => Promise<void>
	// A prompt that the person sent: input of the person. The work of the agent does not show that the person is there.
	prompt: () => Promise<void>
	// On a tool result of the main loop: the check-in after a pomodoro is completed, with the line that tells the person.
	// One time for each pomodoro, and not a check-in that was necessary before the Mac went into sleep.
	maybeCheckIn: () => Promise<MaybeCheckInNote>
	// A completed response of the main loop. It can contain the summary.
	reply: (text: string) => Promise<void>
	// The output of /pomodoro for `args`.
	command: (args: string) => Promise<string>
}

export function createInstance(
	host: Host,
	options: {
		settings: Settings
		remote: boolean
		kept?: unknown
		language: Language
	},
): Instance {
	const { settings, remote, language } = options
	let state: State = {
		...initial,
		sentKey: typeof options.kept === 'number' ? options.kept : undefined,
	}
	// The function that stops the clock.
	let cancelClock: (() => void) | undefined
	let isStopped = false
	const isRunning = () => cancelClock != null && !isStopped
	// The time when the last tick started. The clock stops during a sleep of the Mac. Thus, after the sleep, the first
	// event can come before the first tick. Then the tick runs first. It finds the break from the input before the sleep,
	// and the instance does not send a check-in that was necessary before the sleep.
	let lastTickAt = 0
	// A tick. If the tick fails, the next tick tries again.
	const tryTick = async () => {
		try {
			await runTick()
		} catch {
			// The next tick tries again.
		}
	}
	const catchUp = async () => {
		const now = await host.now()
		if (isRunning() && now - lastTickAt >= SHORT_BREAK) await tryTick()
	}

	// The alert of the agent, then the chime.
	async function alert(text: string, hasSound: boolean, mark: string) {
		await host.notify(text, mark).catch(() => {})
		// Ghostty shows the banner of the tab that is in front for only some seconds, and a Focus prevents the banner. The
		// chime does not have these problems.
		if (hasSound) await host.run(CHIME).catch(() => {})
	}

	// The output of a command, or '' if the command cannot run.
	const output = async (argv: readonly string[]) => {
		try {
			return await host.run(argv, 5_000)
		} catch {
			return ''
		}
	}

	async function runTick() {
		const now = await host.now()
		lastTickAt = now
		// ioreg sees the input of the console, not the input of an SSH session. Where ioreg gives no output (not macOS), the
		// prompts of the person are the only input, and there is no lock.
		const idleMs = remote ? undefined : ioregIdleMs(await output(IOREG))
		const isLocked =
			idleMs != null && (await output(LOCK)).includes('"IOConsoleLocked" = Yes')
		const next = tick(
			state,
			{
				now,
				timer: (await host.load('timer')) ?? {},
				isLocked,
				idleMs,
			},
			settings,
			language,
		)
		state = next.state
		for (const effect of next.effects) {
			// If the instance stopped during the tick, the tick does not do its remaining effects, because its session stopped.
			if (isStopped) return
			if (effect.type === 'persist') await host.save('timer', effect.timer)
			else if (effect.type === 'show') host.show(effect.label, effect.warning)
			else if (effect.type === 'alert')
				await alert(effect.text, effect.sound, effect.mark)
			else if (effect.type === 'tally')
				await tally(now, effect.entries).catch(() => {})
			else effect satisfies never
		}
	}

	// Adds `entries` to the tally, and removes the entries from before yesterday. Two sessions that tick at the same moment
	// find the same pomodoro or the same break. Thus, an entry that the tally has is not added again.
	async function tally(now: number, entries: TallyEntry[]) {
		const stored = (await host.load('tally')) ?? []
		// The time that comes from the shared timer: the end of a pomodoro, or the start of a break. Each session measures
		// the end of a break, and the results can be different by some milliseconds.
		const sharedAt = (entry: TallyEntry) =>
			entry.kind === 'break' ? entry.at - entry.ms : entry.at
		await host.save('tally', [
			...stored.filter((entry) => entry.at >= yesterdayStart(now)),
			...entries.filter((entry) =>
				stored.every(
					(old) => old.kind !== entry.kind || sharedAt(old) !== sharedAt(entry),
				),
			),
		])
	}

	// Starts or stops quiet for all sessions of the agent, then runs a tick immediately: the count shows the change. When
	// quiet stops and it is time for a break, the alert comes immediately, also less than 5 minutes after the last alert.
	// After a sleep, the tick runs first. Thus, the gap does not stop the quiet that the command starts.
	async function toggleQuiet() {
		await catchUp()
		const now = await host.now()
		const timer = quietToggled((await host.load('timer')) ?? {}, now)
		await host.save('timer', timer)
		// Only where the clock runs, which is where the agent shows the count.
		if (isRunning()) await tryTick()
		return timer.quietAt != null
			? messages[language].quietOn
			: messages[language].quietOff
	}

	async function log(text: string) {
		const at = await host.now()
		const checkIns = (await host.load('checkIns')) ?? []
		await host.save('checkIns', logged(checkIns, { at, text }))
	}

	return {
		start() {
			if (cancelClock !== undefined || isStopped) return
			// ponytail: ticks for each open session. If many sessions are important, make all sessions use the same ticks
			void tryTick()
			cancelClock = host.every(TICK, () => void tryTick())
		},
		stop() {
			isStopped = true
			cancelClock?.()
		},
		tick: runTick,
		async prompt() {
			await catchUp()
			const now = await host.now()
			state = { ...state, lastInput: now }
		},
		async maybeCheckIn() {
			await catchUp()
			const next = noted(state)
			state = next.state
			const { checkIn } = next
			if (checkIn == null) return null
			host.keep(checkIn.key)
			return {
				checkIn: checkIn.text,
				notice: `${tomato(settings)}${messages[language].notice}`,
			}
		},
		async reply(text) {
			const next = summed(state, text)
			state = next.state
			if (next.log !== undefined) await log(next.log).catch(() => {})
		},
		async command(args) {
			if (args.trim() === 'quiet') return toggleQuiet()
			if (!['', 'today'].includes(args.trim())) return messages[language].usage
			return today(
				{
					tally: (await host.load('tally')) ?? [],
					log: (await host.load('checkIns')) ?? [],
					timer: (await host.load('timer')) ?? {},
					now: await host.now(),
				},
				settings,
				language,
			)
		},
	}
}

// The agent makes the decision if and when to write a summary. The note does not stop the agent and does not give the
// person a decision to make. At the end of a set, the note tells about the long break.
const check = (minutes: number, isSetUp: boolean) =>
	`[Pomodoro] It is ${minutes} minutes since the user's last break. Continue the task. ` +
	'If it helps the user, include a short summary of the session in your next reply. In the summary, tell if the ' +
	'session continues to agree with the initial goal. Put the summary in a paragraph that starts with "Pomodoro:". ' +
	(isSetUp
		? 'Tell the user to start a break of 15 to 30 minutes. The user completed a set of 4 pomodoros.'
		: 'Tell the user to start a break.')

// 🍅 before a line, unless the setting is off. If the setting is off, `word` replaces 🍅 where the line is not
// clear without a name.
const tomato = (settings: Settings, word = '') =>
	settings.emoji ? '🍅 ' : word

// This module exports it for its tests, which read the `State` that only the instance can see.
export function tick(
	previous: State,
	{ now, timer, isLocked, idleMs }: Tick,
	settings: Settings,
	language: Language,
): { state: State; effects: Effect[] } {
	const text = messages[language]
	// The time of the lock. The instance keeps it from the first tick that saw the lock.
	const lockedSince = isLocked ? (previous.lockedSince ?? now) : undefined
	// A gap is the length of a break with no tick: the computer was in sleep, or no session was open. A gap stops quiet,
	// as a break does. The last tick comes not more than 10 seconds before the lid closes. Thus, a shorter sleep is not a
	// gap.
	// ponytail: the time with no session open starts at the last tick. If that is important, store the time when a session
	// stops
	const isGap = timer.seenAt == null || now - timer.seenAt >= SHORT_BREAK
	// The input of the person since approximately the last tick, but not on the lock screen (an incorrect password, or the
	// correct password). The limit is 1 second less than the time between two ticks. Thus, only one tick sees the movement
	// of a jiggler or a key as new.
	const inputAt =
		idleMs != null && idleMs < TICK - 1_000 && !isLocked
			? now - idleMs
			: undefined
	// The input that the previous tick saw, if this tick also sees input, but not across a gap. It is the first input of
	// two ticks in a row. The time since the last tick of this session shows the gap. The shared timer possibly does not
	// show it, because a different session can tick first after a sleep.
	const firstAt =
		inputAt != null && now - (previous.tickAt ?? 0) < SHORT_BREAK
			? previous.inputAt
			: undefined
	const state = {
		...previous,
		tickAt: now,
		lockedSince,
		inputAt,
		// Input counts when two ticks in a row saw it. Thus, one accidental key does not count. On a first installation,
		// input counts immediately. After a lock, the second unlocked tick that sees input finds that the person is back.
		...(inputAt != null &&
			(firstAt != null || timer.lastInput == null) && {
				lastInput: Math.max(previous.lastInput ?? 0, inputAt),
			}),
	}
	// Quiet continues for the length of a set from its start: 4 pomodoros and the 3 short breaks between them. Thus, if
	// the person does not stop quiet after a meeting, quiet stops automatically.
	const { quietAt } = timer
	const isQuiet =
		quietAt != null &&
		!isGap &&
		now < quietAt + SET * POMODORO + (SET - 1) * SHORT_BREAK
	// The last input of the person, from the idle time of ioreg and the prompts that the person sends. Without the idle
	// time, only the prompts. The last input from all sessions. Thus, an idle session cannot stop the pomodoro of a
	// different session that the person uses. The work of the agent does not show that the person is there: a break can
	// occur while the agent runs. While quiet is on, the person is there until the screen locks. Thus, in a call, a long
	// time without input is not a break. Only a lock that continues for the length of a break is a break.
	const lastInput = Math.max(
		timer.lastInput ?? 0,
		state.lastInput ?? 0,
		isQuiet ? (lockedSince ?? now) : 0,
	)
	// The time since the person was there for the last time. A lock starts the time away immediately.
	const idle =
		now - Math.min(lastInput, lockedSince ?? Number.POSITIVE_INFINITY)

	// The break started at the last input of the person.
	if (idle >= SHORT_BREAK)
		return {
			state: { ...state, due: undefined },
			effects: [
				{
					type: 'persist',
					timer: onBreak(timer, { now, lastInput }),
				},
				{
					type: 'show',
					label: `${tomato(settings, 'pomodoro ')}${text.onABreak}`,
				},
			],
		}
	const effects: Effect[] = []

	// The start of the break that this tick stops: the break that a tick found, or a gap. A gap starts at the last input
	// of the person before the gap.
	const leftAt =
		timer.breakStart ?? (isGap ? (timer.lastInput ?? timer.seenAt) : undefined)
	let blockStart = timer.blockStart ?? now
	let done = timer.done ?? 0
	// If the pomodoro of the stretch since the last break is completed, and thus in the tally (0.7.0 kept a count).
	let isCounted = Boolean(timer.counted)
	const entries: TallyEntry[] = []
	if (leftAt !== undefined) {
		// The person is back at the input that the first of the two ticks saw. This input occurred less than one tick after
		// the end of the break. Thus, the wait for the second tick does not make the break longer. If not, the person is back
		// at the last time that the person was there, for example at a prompt.
		const backAt = firstAt ?? now - idle
		// A time away that is shorter than a break is not a break, because a gap can start after the last input of the
		// person. Then the stretch since the last break continues, as if the instance found no break.
		if (backAt - leftAt >= SHORT_BREAK) {
			// The pomodoro that was completed before the break counts, but not a pomodoro that the break stopped before its end.
			// A long break starts a new set. A break that started before the first input of the person (at 0: no idle time or
			// prompt at that time) started a long time before.
			const away = backAt - leftAt
			const runMs = Math.max(0, leftAt - blockStart)
			const isUpBefore = isCounted || runMs >= POMODORO
			done = away >= LONG_BREAK ? 0 : done + (isUpBefore ? 1 : 0)
			// These go into the tally: the pomodoro if no tick saw it completed (the lid closed immediately after it), and the
			// break if it started after the first input. A break before the first input has no length to show. The pomodoro of
			// the new stretch is not in the tally at this time.
			if (isUpBefore && !isCounted)
				entries.push({ at: blockStart + POMODORO, kind: 'pomodoro' })
			if (leftAt !== 0)
				entries.push({ at: backAt, kind: 'break', ms: away, runMs })
			blockStart = backAt
			isCounted = false
		}
	}
	const worked = now - blockStart
	const minutes = Math.floor(worked / MINUTE)
	// After the person is away for some time, or while the screen is locked, the person is possibly on the break.
	const isHere = idle < AWAY && lockedSince === undefined
	// The pomodoro is completed when its 25 minutes are over and the person is at the computer. The set, the tally, the
	// alert, the warning and the check-in all use this. Thus, a pomodoro counts if its alert came, also if the person made
	// no more input (docs/adr/0006). The first session that ticks at that time adds the pomodoro to the tally.
	const isUp = isCounted || (isHere ? now : lastInput) - blockStart >= POMODORO
	if (isUp && !isCounted)
		entries.push({ at: blockStart + POMODORO, kind: 'pomodoro' })
	// After a pomodoro is completed, it is time for a break, but not while quiet is on. Then the count continues, but the
	// alert, the warning and the notes to the agent do not tell about a break.
	const isDue = isUp && !isQuiet
	// The pomodoro in progress in the set. The next pomodoro starts only after a break. Thus, a completed pomodoro stays
	// at 25 minutes until the break. After the pomodoro is completed: if the set is completed, from the fourth pomodoro
	// until a long break.
	const position = done + 1
	const isSetUp = position >= SET
	const alertedAt = timer.alertedAt ?? 0
	const shouldAlert =
		isDue && isHere && (alertedAt < blockStart || now - alertedAt >= REPEAT)

	effects.push(
		{
			type: 'persist',
			timer: working(timer, {
				now,
				lastInput,
				blockStart,
				done,
				alertedAt: shouldAlert ? now : alertedAt,
				quiet: isQuiet,
				counted: isUp,
			}),
		},
		{
			type: 'show',
			label: `${tomato(settings, 'pomodoro ')}${isQuiet ? `${text.quiet} · ` : ''}${text.count(position, Math.floor(Math.min(worked, POMODORO) / MINUTE))}`,
			warning: isDue
				? `${tomato(settings)}${(isSetUp ? text.dueLong : text.due)(minutes)}`
				: undefined,
		},
	)
	// Before the alert, because the alert waits for its chime, and the session can stop during that time.
	if (entries.length > 0) effects.push({ type: 'tally', entries })
	if (shouldAlert)
		effects.push({
			type: 'alert',
			text: (isSetUp ? text.alertLong : text.alert)(minutes),
			mark: tomato(settings),
			sound: settings.sound,
		})
	// One check-in for each pomodoro, thus for each stretch, after the pomodoro is completed and until a break, but not
	// while quiet is on. Its key is the end of the pomodoro.
	const due = isDue
		? { key: blockStart + POMODORO, text: check(minutes, isSetUp) }
		: undefined
	return { state: { ...state, due }, effects }
}

// The check-in goes on a tool result of the main loop, one time for each pomodoro. From this point, it counts as sent.
// Thus, if two tool results come at the same time, only one of them transmits it. The key of a check-in only increases.
// A key that 0.7.0 kept can be a subsequent time in the same stretch, because 0.7.0 gave a check-in each 25 minutes.
// Then the instance does not give one more check-in for that stretch.
const noted = (
	state: State,
): {
	state: State
	checkIn?: { key: number; text: string }
} => {
	const { due } = state
	if (due == null || due.key <= (state.sentKey ?? 0)) return { state }
	return {
		state: { ...state, sentKey: due.key, awaitingSummary: true },
		checkIn: due,
	}
}

// The summary can come in one of the responses after the check-in, during a task or in a subsequent turn. The instance
// logs the first summary.
function summed(state: State, text: string): { state: State; log?: string } {
	const found = state.awaitingSummary ? summary(text) : undefined
	if (found === undefined) return { state }
	return { state: { ...state, awaitingSummary: false }, log: found }
}

// The summary that the note tells the agent to write: the first paragraph of a reply that starts with "Pomodoro:".
// Markdown around the label (**Pomodoro:**) or a word before its colon (Pomodoro check-in:) is permitted. Undefined:
// the agent did not write a summary.
const summary = (reply: string) =>
	reply
		.split(/\n\s*\n/)
		.find((paragraph) => /^[\s#>*_]*pomodoro\b[^:\n]{0,20}:/i.test(paragraph))
		?.replace(/^[\s#>*_]+/, '')
		.replaceAll('**', '')
		.trim()

// Adds `entry` to the log, with its text cut to 4,000 characters, and removes the entries from before yesterday.
const logged = (log: CheckIn[], entry: CheckIn): CheckIn[] => [
	...log.filter((c) => c.at >= yesterdayStart(entry.at)),
	{ ...entry, text: entry.text.slice(0, 4_000) },
]

// The tally of the day, in local time, then the check-ins of the day. A long break counts only after a pomodoro of the
// day. Thus, the time before the first pomodoro of the day does not count. A stretch counts on the day that it stopped.
// The stretch in progress (or the stretch that the break in progress stopped) counts if a tick saw it a short time
// before.
function today(
	{
		tally,
		log,
		timer,
		now,
	}: { tally: TallyEntry[]; log: CheckIn[]; timer: Timer; now: number },
	settings: Settings,
	language: Language,
) {
	const day = (at: number) => new Date(at).toDateString()
	const date = new Date(now)
	date.setDate(date.getDate() - 1)
	const yesterday = date.toDateString()
	const isToday = (at: number) => day(at) === day(now)
	const pomodoros = tally.filter((entry) => entry.kind === 'pomodoro')
	const breaks = tally.filter((entry) => entry.kind === 'break')
	const todays = pomodoros.filter((p) => isToday(p.at))
	const current =
		timer.blockStart != null && now - (timer.seenAt ?? 0) < SHORT_BREAK
			? (timer.breakStart ?? now) - timer.blockStart
			: 0
	const stretches = [
		current,
		...breaks.filter((b) => isToday(b.at - b.ms)).map((b) => b.runMs),
	]
	const head =
		todays.length === 0
			? messages[language].noPomodoros
			: messages[language].today({
					mark: tomato(settings),
					pomodoros: todays.length,
					yesterday: pomodoros.filter((p) => day(p.at) === yesterday).length,
					longBreaks: breaks.filter(
						(b) =>
							isToday(b.at) &&
							b.ms >= LONG_BREAK &&
							todays.some((p) => p.at < b.at),
					).length,
					// The stretches that continue 5 minutes or more after the end of their pomodoro, also the stretch in progress.
					late: stretches.filter((ms) => ms >= POMODORO + REPEAT).length,
					// The last input can come before the end of the pomodoro. But a day with a pomodoro has 25 minutes or more.
					longest: Math.floor(Math.max(POMODORO, ...stretches) / MINUTE),
				})
	return [
		head,
		...log
			.filter((c) => isToday(c.at))
			.map(
				({ at, text }) =>
					`${new Date(at).toTimeString().slice(0, 5)}  ${text.replaceAll('\n', '\n       ')}`,
			),
	].join('\n')
}
