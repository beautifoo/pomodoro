import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import plugin from '../../packages/claude/.claude-plugin/plugin.json'
import {
	CHIME,
	type CheckIn,
	command,
	createInstance,
	DEFAULTS,
	type Host,
	LOCK,
	MINUTE,
	type Settings,
	type Stored,
	settingsFrom,
	type TallyEntry,
	TICK,
	type Timer,
	tick,
} from './index'
import { LANGUAGES, type Language, messages } from './messages'

const T0 = 1_700_000_000_000
const DAY = 24 * 60 * MINUTE
// 9:00 local time on the day after the day of T0, and `minutes` after that time. The days of the tally are in local
// time.
const NINE = new Date(T0 + DAY).setHours(9, 0, 0, 0)
const nine = (minutes: number) => NINE + minutes * MINUTE

// Claude Code uses plugin.json to validate its settings. The two agents use settingsFrom, which must agree with
// plugin.json.
test("plugin.json's defaults are settingsFrom's", () => {
	expect(
		Object.fromEntries(
			Object.entries(plugin.userConfig).map(([key, f]) => [key, f.default]),
		),
	).toEqual(DEFAULTS)
	expect(settingsFrom({})).toEqual(DEFAULTS)
})

// The /config command of Claude Code shows the rows of plugin.json. The plugin then gives the rows labels in the
// language of the person.
test("plugin.json's titles and descriptions are the English ones", () => {
	expect(
		Object.fromEntries(
			Object.entries(plugin.userConfig).map(([key, f]) => [
				key,
				{ label: f.title, description: f.description },
			]),
		),
	).toEqual(messages.en.settings)
})

// The two agents register /pomodoro with this value. Thus, they cannot use English as a fallback.
test.each([...LANGUAGES])('/pomodoro is described in %p', (language) => {
	expect(command(language)).toEqual({
		name: 'pomodoro',
		description: messages[language].description,
	})
})

test('settingsFrom names every value of the wrong kind, takes an empty one as left out, and ignores the keys of older versions', () => {
	expect(
		settingsFrom({
			workMinutes: 0,
			breakMinutes: '',
			moveSeconds: 'abc',
			checkIn: false,
			sound: false,
		}),
	).toEqual({ sound: false, emoji: true })
	expect(settingsFrom({ sound: 1, emoji: 'no' })).toEqual({
		problems: ['sound must be a boolean', 'emoji must be a boolean'],
	})
	for (const json of [[], null, 25])
		expect(settingsFrom(json)).toEqual({
			problems: ['the file must contain a JSON object'],
		})
	expect(settingsFrom({ sound: '' })).toEqual(DEFAULTS)
	expect(settingsFrom({ theme: 'dark' })).toEqual(DEFAULTS)
	// In the language of the person, when the agent knows it (Pi).
	expect(settingsFrom({ sound: 1 }, 'it')).toEqual({
		problems: ['sound deve essere true o false'],
	})
	expect(settingsFrom(null, 'de')).toEqual({
		problems: ['die Datei muss ein JSON-Objekt enthalten'],
	})
})

type Pending = { at: number; every?: number; fn: () => void }

// An agent in memory has a clock at T0, the store, ioreg and the alert of the agent. It also records the instructions
// that the host got. The test can read and change the store. For example, it can change the times in the store to
// previous times, to simulate a stretch with no tick. ioreg gives `idle(now)` (null: no ioreg), and it tells if the
// screen is `locked(now)`.
function world({
	idle = () => 0,
	locked = () => false,
	seed = {},
}: {
	idle?: (now: number) => number | null
	locked?: (now: number) => boolean
	seed?: Record<string, unknown>
} = {}) {
	let now = T0
	// A Set iterates in the sequence in which items were added. Thus, if two timers must run at the same time, the timer
	// that was set first runs first.
	const timers = new Set<Pending>()
	const schedule = (pending: Pending) => {
		timers.add(pending)
		return () => void timers.delete(pending)
	}
	const store: Record<string, unknown> = { ...seed }
	const runs: (readonly string[])[] = []
	const shows: { label: string; warning?: string }[] = []
	const notified: string[] = []
	const keeps: number[] = []
	const host: Host = {
		now: async () => now,
		every: (ms, fn) => schedule({ at: now + ms, every: ms, fn }),
		load: async (key) => store[key] as Stored[typeof key] | undefined,
		save: async (key, value) => {
			store[key] = value
		},
		run: async (argv) => {
			runs.push(argv)
			if (argv[0] !== 'ioreg') return ''
			const ms = idle(now)
			if (ms === null) throw new Error('no ioreg')
			// ioreg prints the line with this indent.
			if (argv.join(' ') === LOCK.join(' '))
				return `  |   "IOConsoleLocked" = ${locked(now) ? 'Yes' : 'No'}\n`
			return `    |   "HIDIdleTime" = ${ms * 1e6}\n`
		},
		show: (label, warning) => {
			shows.push({ label, warning })
		},
		notify: async (text, mark) => {
			notified.push(`${mark}${text}`)
		},
		keep: (kept) => {
			keeps.push(kept)
		},
	}

	// Moves the clock to `to`, and runs each timer with a time before or at `to`, at the time of that timer. All calls to
	// the host resolve immediately. Thus, the work that a timer starts (a tick) is done before the next turn of the event
	// loop.
	async function set(to: number) {
		for (;;) {
			await new Promise((resolve) => setImmediate(resolve))
			let next: Pending | undefined
			for (const pending of timers)
				if (pending.at <= to && (next === undefined || pending.at < next.at))
					next = pending
			if (next === undefined) break
			now = next.at
			timers.delete(next)
			if (next.every !== undefined) {
				next.at += next.every
				timers.add(next)
			}
			next.fn()
		}
		now = to
	}

	return {
		host,
		store,
		runs,
		shows,
		notified,
		keeps,
		now: () => now,
		set,
		advance: (ms: number) => set(now + ms),
		settle: () => set(now),
		// A Mac in sleep mode: the clock moves forward, and all timers move with it, but no timer runs.
		sleep: (ms: number) => {
			now += ms
			for (const pending of timers) pending.at += ms
		},
		pending: () => timers.size,
		label: () => shows.at(-1)?.label,
	}
}

type World = ReturnType<typeof world>

// An instance on the host of the world. It starts as in a terminal session.
function start(
	w: World,
	settings: Partial<Settings> = {},
	options: { remote?: boolean; kept?: unknown; language?: Language } = {},
) {
	const pomodoro = createInstance(w.host, {
		settings: { ...DEFAULTS, ...settings },
		remote: false,
		language: 'en',
		...options,
	})
	pomodoro.start()
	return pomodoro
}

// The idle time that ioreg gives for input at each of `times`. It counts from the last input at or before `now`, or
// from a long time before the first input.
const inputs = (times: number[]) => (now: number) =>
	now - Math.max(T0 - DAY, ...times.filter((at) => at <= now))

// Input at intervals of 2 seconds from `from` to `to`, as when the person uses the computer continuously.
const steady = (from: number, to: number) =>
	Array.from({ length: (to - from) / 2_000 + 1 }, (_, i) => from + i * 2_000)

// The chime commands that the alerts ran.
const sounds = (w: World) => w.runs.filter(([command]) => command === 'afplay')

const texts = (checkIns: unknown) => (checkIns as CheckIn[]).map((c) => c.text)

// An instance at minute 26 of a pomodoro, after it gave its check-in.
async function checkedIn(w: World) {
	const pomodoro = start(w)
	await w.advance(26 * MINUTE)
	expect((await pomodoro.maybeCheckIn())?.checkIn).toBeDefined()
	return pomodoro
}

test('alerts when a pomodoro is up, then every 5 minutes while there is no break', async () => {
	const w = world()
	start(w)
	await w.advance(24 * MINUTE)
	expect(w.notified).toEqual([])
	await w.advance(MINUTE)
	expect(w.shows.at(-1)).toEqual({
		label: '🍅 1 of 4 · 25/25m',
		warning: '🍅 25m, time for a break',
	})
	await w.advance(5 * MINUTE)
	expect(w.notified).toEqual([
		'🍅 25 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
		'🍅 30 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
	])
	// Ghostty shows the banner of the front tab for only some seconds, and a Focus prevents it. Thus, each alert also runs
	// the chime.
	expect(sounds(w)).toEqual([CHIME, CHIME])
})

test('no chime when turned off', async () => {
	const w = world()
	start(w, { sound: false })
	await w.advance(25 * MINUTE)
	expect(w.notified.length).toBe(1)
	expect(sounds(w)).toEqual([])
})

test('a closed lid clears the status line: the pomodoro that starts on waking is not due', async () => {
	const w = world()
	start(w)
	await w.advance(25 * MINUTE)
	expect(w.shows.at(-1)?.warning).toBe('🍅 25m, time for a break')

	// The Mac is in sleep mode for 10 minutes, and the person touches the keyboard after the sleep. The pomodoro that was
	// up before the sleep counts.
	w.sleep(10 * MINUTE)
	await w.advance(MINUTE)
	expect(w.shows.at(-1)).toEqual({
		label: '🍅 2 of 4 · 0/25m',
		warning: undefined,
	})
})

test('a break of just 3 minutes counts, and no alert comes during it', async () => {
	const leftAt = T0 + 25 * MINUTE + 10_000
	const backAt = leftAt + 3 * MINUTE + 5_000
	const w = world({
		idle: (now) => (now >= leftAt && now < backAt ? now - leftAt : 0),
	})
	start(w)
	await w.advance(25 * MINUTE)
	expect(w.notified.length).toBe(1)

	await w.set(leftAt + 3 * MINUTE + 2_000)
	expect(w.label()).toBe('🍅 on a break')
	expect(w.notified.length).toBe(1)

	// The person is back at work: this is the second pomodoro of the set. Its alert occurs 25 minutes after the person is
	// back.
	await w.set(T0 + 29 * MINUTE)
	expect(w.label()).toBe('🍅 2 of 4 · 0/25m')
	await w.advance(24 * MINUTE)
	expect(w.notified.length).toBe(1)
	await w.advance(MINUTE)
	expect(w.notified.length).toBe(2)
})

test('a gap with no tick (sleep, no session open) counts as a break', async () => {
	// If the last tick was 1 minute before, the pomodoro continues. If it was 3 minutes before, there was a gap.
	for (const [seenAgo, label] of [
		[MINUTE, '🍅 1 of 4 · 20/25m'],
		[3 * MINUTE, '🍅 1 of 4 · 0/25m'],
	] as const) {
		const w = world({
			seed: { timer: { blockStart: T0 - 20 * MINUTE, seenAt: T0 - seenAgo } },
		})
		start(w)
		await w.settle()
		expect(w.label()).toBe(label)
	}

	const w = world({
		seed: {
			timer: { blockStart: T0 - 180 * MINUTE, seenAt: T0 - 60 * MINUTE },
		},
	})
	start(w)
	await w.advance(MINUTE)
	expect(w.notified.length).toBe(0)
	await w.advance(24 * MINUTE)
	expect(w.notified.length).toBe(1)
})

// After the sleep, one session ticks first and refreshes the shared timer. Thus, the shared timer shows no gap to the
// other session.
test('a closed lid is a break when two sessions are open', async () => {
	// The person uses the computer until minute 20, closes the lid for 10 minutes, and then uses the computer again. The
	// two sessions tick 3 seconds apart.
	const w = world()
	start(w)
	await w.advance(3_000)
	start(w)
	await w.set(T0 + 20 * MINUTE)
	w.sleep(10 * MINUTE)
	await w.advance(MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 0/25m')
})

// The input that the last tick saw can be 9 seconds before that tick. This must not make the time away longer.
test('a lid closed for 2 minutes 45 seconds is no break, also after some seconds with no input', async () => {
	// The last tick before the sleep, at minute 20, sees the input of 8 seconds before. No tick sees the last input.
	const closedAt = T0 + 20 * MINUTE + 9_000
	const openedAt = closedAt + 165_000
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 20 * MINUTE - 8_000),
			closedAt,
			...steady(openedAt, openedAt + MINUTE),
		]),
	})
	start(w)
	await w.set(closedAt)
	w.sleep(165_000)
	await w.advance(30_000)
	expect(w.label()).toBe('🍅 1 of 4 · 23/25m')
})

describe('stop cancels the clock, and no tick runs after it', () => {
	// This gives the clock before and after the stop. It also gives the labels that the instance showed and the commands
	// that it ran, at the stop and 10 minutes after it.
	const stopped = async () => {
		const w = world()
		const pomodoro = start(w)
		await w.settle()
		const pendingBefore = w.pending()
		pomodoro.stop()
		const pendingAfter = w.pending()
		const [shown, ran] = [w.shows.length, w.runs.length]
		await w.advance(10 * MINUTE)
		return { w, pendingBefore, pendingAfter, shown, ran }
	}

	test('the clock is set before the stop', async () => {
		expect((await stopped()).pendingBefore).toBe(1)
	})

	test('the stop cancels the clock', async () => {
		expect((await stopped()).pendingAfter).toBe(0)
	})

	test('nothing is shown or run after the stop', async () => {
		const { w, shown, ran } = await stopped()
		expect([w.shows.length, w.runs.length]).toEqual([shown, ran])
	})
})

// The instance stops while its first tick runs. That tick then has no effect. Thus, a session that replaced the
// instance does not see the count of the stopped instance.
describe('a stop while the first tick is under way', () => {
	const stoppedEarly = async () => {
		const w = world()
		start(w).stop()
		await w.advance(10 * MINUTE)
		return w
	}

	test('shows no count', async () => {
		expect((await stoppedEarly()).shows.length).toBe(0)
	})

	test('saves no timer', async () => {
		expect((await stoppedEarly()).store.timer).toBeUndefined()
	})

	test('leaves no clock', async () => {
		expect((await stoppedEarly()).pending()).toBe(0)
	})
})

describe("over SSH ioreg never runs: the person's prompts stand in, and 3 minutes without one is a break, 2 is not", () => {
	const remote = async () => {
		const w = world()
		const pomodoro = start(w, {}, { remote: true })
		await w.settle()
		await pomodoro.prompt()
		await w.advance(3 * MINUTE)
		return w
	}

	test('ioreg never runs', async () => {
		expect((await remote()).runs).toEqual([])
	})

	// There is no prompt before the first tick. Thus, no data tells if the person was there, or how long the person was
	// away. The test keeps each label one time, when it changes.
	test('3 minutes without a prompt is a break, 2 is not', async () => {
		const w = await remote()
		expect(
			w.shows
				.map(({ label }) => label)
				.filter((label, i, all) => {
					const [previous] = all.slice(i - 1, i)
					return label !== previous
				}),
		).toEqual([
			'🍅 on a break',
			'🍅 1 of 4 · 0/25m',
			'🍅 1 of 4 · 1/25m',
			'🍅 1 of 4 · 2/25m',
			'🍅 on a break',
		])
	})
})

test("one check-in per pomodoro, so one until a break, on a main-loop tool result, kept so that a reloaded instance doesn't give it again", async () => {
	const w = world()
	const pomodoro = start(w)
	await w.advance(26 * MINUTE)
	expect(await pomodoro.maybeCheckIn()).toEqual({
		checkIn: expect.stringContaining(
			"[Pomodoro] It is 26 minutes since the user's last break.",
		),
		notice: '🍅 Pomodoro: told the agent your pomodoro is up.',
	})
	expect(await pomodoro.maybeCheckIn()).toBeNull()
	expect(w.keeps).toEqual([T0 + 25 * MINUTE])

	// A reload (a /config change): the next instance of the session gets the value that this instance kept.
	pomodoro.stop()
	const reloaded = start(w, {}, { kept: w.keeps[0] })
	await w.settle()
	expect(await reloaded.maybeCheckIn()).toBeNull()
	// There is no break for 25 more minutes. Thus, the next pomodoro does not start, and there is no second check-in.
	await w.advance(25 * MINUTE)
	expect(await reloaded.maybeCheckIn()).toBeNull()
	expect(w.keeps).toEqual([T0 + 25 * MINUTE])
})

// 0.7.0 gave a check-in at intervals of 25 minutes. The check-in that it kept (the second of this stretch) is used as
// the check-in of this pomodoro.
test('a check-in kept by 0.7.0 later in the stretch is not given again', async () => {
	const blockStart = T0 - 55 * MINUTE
	const w = world({
		seed: {
			timer: { blockStart, seenAt: T0 - 30_000, lastInput: T0, counted: 2 },
		},
	})
	const pomodoro = start(w, {}, { kept: blockStart + 50 * MINUTE })
	await w.settle()
	expect(await pomodoro.maybeCheckIn()).toBeNull()
})

describe('a break clears the check-in due', () => {
	// After 26 minutes, the person is away for 6 minutes.
	const afterBreak = async () => {
		let leftAt = Infinity
		const w = world({ idle: (now) => (now >= leftAt ? now - leftAt : 0) })
		const pomodoro = start(w)
		await w.advance(26 * MINUTE)
		leftAt = w.now()
		await w.advance(6 * MINUTE)
		return { w, pomodoro }
	}

	test('the person is on a break', async () => {
		expect((await afterBreak()).w.label()).toBe('🍅 on a break')
	})

	test('no check-in is given', async () => {
		const { pomodoro } = await afterBreak()
		expect(await pomodoro.maybeCheckIn()).toBeNull()
	})
})

describe("the check-in's summary is logged from the first reply that has one", () => {
	// A summary before the check-in, the check-in, replies with and without a summary, and one more tool result.
	const replied = async () => {
		const w = world()
		const pomodoro = start(w)
		// The instance does not wait for a summary before the check-in.
		await pomodoro.reply('Pomodoro: early.')
		await w.advance(26 * MINUTE)
		const maybeNote = await pomodoro.maybeCheckIn()
		await pomodoro.reply('Wrote a.txt.')
		await pomodoro.reply('Done.\n\nPomodoro: on the goal.')
		await pomodoro.reply('Pomodoro: again.')
		// The instance waits for a summary only after the tool result with the check-in.
		const maybeNext = await pomodoro.maybeCheckIn()
		await pomodoro.reply('Pomodoro: after another tool result.')
		return { w, maybeNote, maybeNext }
	}

	test('the check-in is given', async () => {
		expect((await replied()).maybeNote?.checkIn).toBeDefined()
	})

	test('the next tool result gives none', async () => {
		expect((await replied()).maybeNext).toBeNull()
	})

	test('only the first summary after the check-in is logged', async () => {
		expect((await replied()).w.store.checkIns).toEqual([
			{ at: T0 + 26 * MINUTE, text: 'Pomodoro: on the goal.' },
		])
	})
})

test('a summary in a later turn is logged too', async () => {
	const w = world()
	const pomodoro = await checkedIn(w)
	await pomodoro.reply('Done.')
	await pomodoro.reply('Pomodoro: the next turn.')
	expect(texts(w.store.checkIns)).toEqual(['Pomodoro: the next turn.'])
})

test('the summary is the first paragraph that starts with Pomodoro:, and nothing else is', async () => {
	const w = world()
	const pomodoro = await checkedIn(w)
	await pomodoro.reply('Done.\n\nThe pomodoro timer: unchanged.')
	await pomodoro.reply('Fixed the Pomodoro: label.')
	await pomodoro.reply(
		'Ran the tests.\n\n**Pomodoro:** on the goal, the parser is next.\nTake a break.\n\n Pomodoro: again.',
	)
	expect(texts(w.store.checkIns)).toEqual([
		'Pomodoro: on the goal, the parser is next.\nTake a break.',
	])
	const next = world()
	const again = await checkedIn(next)
	await again.reply('## Pomodoro check-in: done so far.')
	expect(texts(next.store.checkIns)).toEqual([
		'Pomodoro check-in: done so far.',
	])
})

test('a long summary is cut to 4,000 characters', async () => {
	const w = world()
	const pomodoro = await checkedIn(w)
	await pomodoro.reply(`Pomodoro: ${'x'.repeat(5_000)}`)
	expect(texts(w.store.checkIns)).toEqual([`Pomodoro: ${'x'.repeat(3_990)}`])
})

describe("check-ins 2 days old are dropped, and /pomodoro today lists only today's", () => {
	// A log from the day before yesterday and from yesterday, and the summary of today.
	const withLog = async () => {
		const w = world({
			seed: {
				checkIns: [
					{ at: T0 - 2 * DAY, text: 'Two days ago.' },
					{ at: T0 - DAY, text: 'Yesterday.' },
				],
			},
		})
		const pomodoro = await checkedIn(w)
		await pomodoro.reply('Pomodoro: today.')
		return { w, pomodoro }
	}

	test('the log keeps yesterday and today', async () => {
		expect(texts((await withLog()).w.store.checkIns)).toEqual([
			'Yesterday.',
			'Pomodoro: today.',
		])
	})

	test("/pomodoro today lists only today's", async () => {
		const { pomodoro } = await withLog()
		expect(await pomodoro.command('today')).toMatch(
			/^Today: 🍅 1 pomodoro \(yesterday 0\), 0 long breaks, 0 late breaks, longest 26m\n\d\d:\d\d {2}Pomodoro: today\.$/,
		)
	})
})

test('/pomodoro today with nothing yet', async () => {
	const w = world()
	const pomodoro = start(w)
	for (const args of ['', ' today '])
		expect(await pomodoro.command(args)).toBe(
			'Today: no pomodoros at this time.',
		)
})

test("/pomodoro lists today's check-ins under the day's count", async () => {
	const w = world()
	const pomodoro = start(w)
	w.store.checkIns = [
		{ at: T0 - 2 * DAY, text: 'Two days ago.' },
		{ at: T0, text: 'Pomodoro: on the goal.' },
		{ at: T0 + 1, text: 'Line one.\nLine two.' },
	]
	for (const args of ['', ' today '])
		expect(await pomodoro.command(args)).toMatch(
			/^Today: no pomodoros at this time\.\n\d\d:\d\d {2}Pomodoro: on the goal\.\n\d\d:\d\d {2}Line one\.\n {7}Line two\.$/,
		)
})

// A world with a clock that starts at `at`.
function worldAt(at: number, options: Parameters<typeof world>[0] = {}) {
	const w = world(options)
	w.sleep(at - T0)
	return w
}

test('the tally counts pomodoros, long breaks, late breaks and the longest stretch', async () => {
	// The person uses the computer for 75 minutes (one pomodoro and a late break) and is away for 4 minutes. Then the
	// person uses it for 26 minutes, is away for 20 minutes, and uses it again.
	const w = worldAt(NINE, {
		idle: inputs([
			...steady(nine(0), nine(75)),
			...steady(nine(79) + 10_000, nine(105) + 10_000),
			...steady(nine(125) + 20_000, nine(152)),
		]),
	})
	const pomodoro = start(w)
	await w.set(nine(152))
	expect(await pomodoro.command('today')).toBe(
		'Today: 🍅 3 pomodoros (yesterday 0), 1 long break, 1 late break, longest 75m',
	)
})

// The stretch before the late break is 30 minutes or more.
test('a break 5 minutes or more after the pomodoro is up is late', async () => {
	for (const [length, late] of [
		[29, '0 late breaks'],
		[30, '1 late break'],
	] as const) {
		// The person uses the computer for `length` minutes, is away for 4 minutes, and then uses it again.
		const w = worldAt(NINE, {
			idle: inputs([
				...steady(nine(0), nine(length)),
				...steady(nine(length + 4) + 10_000, nine(length + 6)),
			]),
		})
		const pomodoro = start(w)
		await w.set(nine(length + 6))
		expect(await pomodoro.command('today')).toBe(
			`Today: 🍅 1 pomodoro (yesterday 0), 0 long breaks, ${late}, longest ${length}m`,
		)
	}
})

test('without the emoji, the count of the day has no tomato', async () => {
	const w = worldAt(NINE)
	const pomodoro = start(w, { emoji: false })
	await w.set(nine(26))
	expect(await pomodoro.command('today')).toBe(
		'Today: 1 pomodoro (yesterday 0), 0 long breaks, 0 late breaks, longest 26m',
	)
})

// The tally counts the same pomodoros as the set. It does not count a pomodoro that is up while the person is away.
test('a pomodoro cut short by a break is not in the tally', async () => {
	// The person uses the computer for 23 minutes, is away for 5 minutes, and then uses it again.
	const w = worldAt(NINE, {
		idle: inputs([
			...steady(nine(0), nine(23)),
			...steady(nine(28) + 10_000, nine(30)),
		]),
	})
	const pomodoro = start(w)
	await w.set(nine(30))
	expect(await pomodoro.command('today')).toBe(
		'Today: no pomodoros at this time.',
	)
})

// The plugin sees no difference between a person who reads and a person who left. Thus, the alert decides.
describe('a person who makes no input from minute 23:30, and starts a break at the alert', () => {
	const obeyed = async () => {
		const w = worldAt(NINE, {
			idle: inputs([
				...steady(nine(0), nine(23) + 30_000),
				...steady(nine(31), nine(32)),
			]),
		})
		const pomodoro = start(w)
		await w.set(nine(31) + 30_000)
		return { w, pomodoro }
	}

	test('the set counts the pomodoro', async () => {
		const { w } = await obeyed()
		expect(w.label()).toBe('🍅 2 of 4 · 0/25m')
	})

	test('the day has one pomodoro, and its longest stretch is 25 minutes', async () => {
		const { pomodoro } = await obeyed()
		expect(await pomodoro.command('today')).toBe(
			'Today: 🍅 1 pomodoro (yesterday 0), 0 long breaks, 0 late breaks, longest 25m',
		)
	})
})

// The session can stop while the chime plays.
test('a pomodoro is in the tally before the chime of its alert ends', async () => {
	const w = worldAt(NINE)
	const run = (argv: readonly string[]) =>
		argv === CHIME ? new Promise<string>(() => {}) : w.host.run(argv)
	start({ ...w, host: { ...w.host, run } })
	await w.set(nine(25))
	expect(w.store.tally).toEqual([{ at: nine(25), kind: 'pomodoro' }])
})

// The limit is 2 minutes.
test.each([
	{ seconds: 118, alerts: 1 },
	{ seconds: 122, alerts: 0 },
])(
	'alerts at minute 25, after $seconds seconds with no input: $alerts',
	async ({ seconds, alerts }) => {
		const w = world({
			idle: inputs(steady(T0, T0 + 25 * MINUTE - seconds * 1_000)),
		})
		start(w)
		await w.set(T0 + 25 * MINUTE)
		expect(w.notified).toHaveLength(alerts)
	},
)

describe('a person who is away for more than 2 minutes at minute 25 gets no alert', () => {
	const away = async () => {
		const w = world({
			idle: inputs(steady(T0, T0 + 22 * MINUTE + 40_000)),
		})
		const pomodoro = start(w)
		await w.set(T0 + 25 * MINUTE + 10_000)
		return { w, pomodoro }
	}

	test('and no warning', async () => {
		const { w } = await away()
		expect(w.shows.at(-1)).toEqual({
			label: '🍅 1 of 4 · 25/25m',
			warning: undefined,
		})
	})

	test('and the agent gets no check-in', async () => {
		const { pomodoro } = await away()
		expect(await pomodoro.maybeCheckIn()).toBeNull()
	})
})

test('a pomodoro counts if its alert came, and no other pomodoro counts', async () => {
	await fc.assert(
		fc.asyncProperty(
			fc.integer({ min: 20 * 60, max: 30 * 60 }),
			fc.integer({ min: 0, max: 20 * 60 }),
			async (from, seconds) => {
				// The person uses the computer for 60 minutes, but makes no input for `seconds` after the second `from`.
				const leftAt = NINE + from * 1_000
				const backAt = leftAt + seconds * 1_000
				const w = worldAt(NINE, {
					idle: (now) => (now >= leftAt && now < backAt ? now - leftAt : 0),
				})
				// The end of each pomodoro that had an alert. The instance stores the timer before the alert.
				const announced = new Set<number>()
				const notify = async () => {
					const { blockStart = 0 } = w.store.timer as Timer
					announced.add(blockStart + 25 * MINUTE)
				}
				start({ ...w, host: { ...w.host, notify } })
				await w.set(nine(60))
				expect(
					(w.store.tally as TallyEntry[])
						.filter((entry) => entry.kind === 'pomodoro')
						.map((entry) => entry.at),
				).toEqual([...announced])
			},
		),
	)
})

test("the night before the first pomodoro is no long break, and its stretch not the day's longest", async () => {
	// On the day before, the person uses the computer from 20:00 to 20:50, and then closes the lid until 8:00. The person
	// uses it from 8:00 to 8:45:30, is away for 20 minutes, and then uses it again.
	const evening = nine(-13 * 60)
	const w = worldAt(evening, {
		idle: inputs([
			...steady(evening, evening + 50 * MINUTE),
			...steady(nine(-60), nine(-15) + 30_000),
			...steady(nine(5) + 10_000, nine(31)),
		]),
	})
	const pomodoro = start(w)
	await w.set(evening + 50 * MINUTE)
	w.sleep(nine(-60) - w.now())
	await w.set(nine(31))
	expect(await pomodoro.command('today')).toBe(
		'Today: 🍅 2 pomodoros (yesterday 1), 1 long break, 1 late break, longest 45m',
	)
})

test('a pomodoro at 23:50 counts for that day', async () => {
	// The person uses the computer for 27 minutes from 23:25, closes the lid until 8:00, and then uses it again.
	const late = nine(14 * 60 + 25)
	const morning = nine(23 * 60)
	const w = worldAt(late, {
		idle: inputs([
			...steady(late, late + 27 * MINUTE),
			...steady(morning, morning + 26 * MINUTE),
		]),
	})
	const pomodoro = start(w)
	await w.set(late + 27 * MINUTE)
	expect(await pomodoro.command('today')).toBe(
		'Today: 🍅 1 pomodoro (yesterday 0), 0 long breaks, 0 late breaks, longest 27m',
	)
	w.sleep(morning - w.now())
	await w.set(morning + 26 * MINUTE)
	expect(await pomodoro.command('today')).toBe(
		'Today: 🍅 1 pomodoro (yesterday 1), 0 long breaks, 0 late breaks, longest 25m',
	)
})

// The tick that stops the break counts the pomodoro, as the set counts it.
test('a pomodoro up just before the lid closed counts, though no tick saw it', async () => {
	// The pomodoro started 24 minutes 30 seconds before. The person uses the computer for 40 more seconds, closes the lid
	// for 10 minutes, and then uses it again.
	const blockStart = NINE - 24 * MINUTE - 30_000
	const w = worldAt(NINE, {
		idle: inputs([
			...steady(blockStart, NINE + 40_000),
			...steady(nine(10) + 40_000, nine(12)),
		]),
		seed: { timer: { blockStart, seenAt: NINE - 30_000, lastInput: NINE } },
	})
	const pomodoro = start(w)
	await w.set(NINE + 40_000)
	w.sleep(10 * MINUTE)
	await w.set(nine(12))
	expect(await pomodoro.command('today')).toBe(
		'Today: 🍅 1 pomodoro (yesterday 0), 0 long breaks, 0 late breaks, longest 25m',
	)
})

// The tick that counts a pomodoro stores the timer with the pomodoro counted. The tick that stops a break stores the
// timer without the break. Thus, the tick of the other session has no pomodoro and no break to add.
test('two sessions add each pomodoro and each break to the tally once', async () => {
	// The person uses the computer for 25 minutes, is away for 4 minutes, and then uses it again.
	const w = worldAt(NINE, {
		idle: inputs([
			...steady(nine(0), nine(25)),
			...steady(nine(29) + 10_000, nine(55)),
		]),
	})
	const sessions = [start(w), start(w)]
	await w.set(nine(55))
	expect(w.store.tally).toEqual([
		{ at: nine(25), kind: 'pomodoro' },
		// The person is back at the first of the two ticks that saw input.
		{
			at: nine(29) + 10_000,
			kind: 'break',
			ms: 4 * MINUTE + 10_000,
			runMs: 25 * MINUTE,
		},
		{ at: nine(54) + 10_000, kind: 'pomodoro' },
	] satisfies TallyEntry[])
	for (const pomodoro of sessions)
		expect(await pomodoro.command('today')).toBe(
			'Today: 🍅 2 pomodoros (yesterday 0), 0 long breaks, 0 late breaks, longest 25m',
		)
})

// Each session reads the timer before the other session stores it. Thus, both sessions find the same pomodoro and the
// same break.
test('two sessions that tick at the same moment add each pomodoro and each break to the tally once', async () => {
	// The person uses the computer for 26 minutes, is away for 4 minutes, and then uses it again.
	const w = worldAt(NINE, {
		idle: inputs([...steady(nine(0), nine(26)), ...steady(nine(30), nine(31))]),
	})
	// This session reads the clock 1 millisecond after the other session, and it stores its data after the other session.
	const late: Host = {
		...w.host,
		now: async () => w.now() + 1,
		save: async (key, value) => {
			await new Promise((resolve) => setImmediate(resolve))
			await w.host.save(key, value)
		},
	}
	start({ ...w, host: late })
	start(w)
	await w.set(nine(31))
	expect((w.store.tally as TallyEntry[]).map((entry) => entry.kind)).toEqual([
		'pomodoro',
		'break',
	])
})

// The tally keeps yesterday from its first minute, and no data from the day before yesterday.
describe("yesterday's count, and the tally keeps today and yesterday", () => {
	// A pomodoro from the day before yesterday, two from yesterday, and one today.
	const tallied = async () => {
		const pomodoroAt = (at: number): TallyEntry => ({ at, kind: 'pomodoro' })
		const w = worldAt(NINE, {
			seed: {
				tally: [
					pomodoroAt(NINE - 2 * DAY),
					pomodoroAt(NINE - DAY),
					pomodoroAt(NINE - DAY + 25 * MINUTE),
				],
			},
		})
		const pomodoro = start(w)
		await w.set(nine(26))
		return { w, pomodoro }
	}

	test("/pomodoro today counts yesterday's", async () => {
		const { pomodoro } = await tallied()
		expect(await pomodoro.command('today')).toBe(
			'Today: 🍅 1 pomodoro (yesterday 2), 0 long breaks, 0 late breaks, longest 26m',
		)
	})

	test('the tally keeps today and yesterday', async () => {
		const { w } = await tallied()
		expect((w.store.tally as TallyEntry[]).map((entry) => entry.at)).toEqual([
			NINE - DAY,
			NINE - DAY + 25 * MINUTE,
			nine(25),
		])
	})
})

// In Zurich, 25 October 2026 has 25 hours. Thus, its first minute is more than 2 days before the last minute of the
// next day.
test('the tally keeps yesterday from its first minute after a 25-hour day', async () => {
	const tz = process.env.TZ
	process.env.TZ = 'Europe/Zurich'
	try {
		const first = new Date(2026, 9, 25, 0, 30).getTime()
		const late = new Date(2026, 9, 26, 23, 10).getTime()
		const w = worldAt(late, {
			seed: { tally: [{ at: first, kind: 'pomodoro' }] },
		})
		start(w)
		await w.set(late + 26 * MINUTE)
		expect((w.store.tally as TallyEntry[]).map((entry) => entry.at)).toEqual([
			first,
			late + 25 * MINUTE,
		])
	} finally {
		if (tz == null) delete process.env.TZ
		else process.env.TZ = tz
	}
})

test('/pomodoro with anything else gives the usage', async () => {
	const w = world()
	const pomodoro = start(w)
	for (const args of ['yesterday', 'quiet now'])
		expect(await pomodoro.command(args)).toBe('Usage: /pomodoro [today|quiet]')
	expect((w.store.timer as Timer | undefined)?.quietAt).toBeUndefined()
})

const QUIET_ON =
	'Quiet is on: there are no alerts or check-ins. Quiet stops after 109 minutes, when you run /pomodoro quiet again, or when you lock the screen or close the lid for 3 minutes. The count continues.'
const QUIET_OFF = 'Quiet is off.'

test('quiet keeps counting with no alert or check-in, and the alert comes as soon as it ends', async () => {
	const w = world()
	const pomodoro = start(w)
	await w.set(T0 + 20 * MINUTE)
	expect(await pomodoro.command('quiet')).toBe(QUIET_ON)
	expect(w.label()).toBe('🍅 quiet · 1 of 4 · 20/25m')
	await w.set(T0 + 60 * MINUTE)
	expect(w.notified).toEqual([])
	expect(await pomodoro.maybeCheckIn()).toBeNull()
	expect(w.shows.at(-1)).toEqual({
		label: '🍅 quiet · 1 of 4 · 25/25m',
		warning: undefined,
	})
	// When quiet is off, a tick runs immediately. It gives the alert, and the next tool result gets the check-in.
	expect(await pomodoro.command(' quiet ')).toBe(QUIET_OFF)
	expect(w.notified).toEqual([
		'🍅 60 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
	])
	expect(w.shows.at(-1)).toEqual({
		label: '🍅 1 of 4 · 25/25m',
		warning: '🍅 60m, time for a break',
	})
	expect((await pomodoro.maybeCheckIn())?.checkIn).toBeDefined()
})

// The alert also occurs when the last alert was 1 minute before quiet started.
test('the alert comes as soon as quiet ends, however soon after the last one', async () => {
	const w = world()
	const pomodoro = start(w)
	await w.set(T0 + 26 * MINUTE)
	await pomodoro.command('quiet')
	await w.set(T0 + 28 * MINUTE)
	await pomodoro.command('quiet')
	expect(w.notified.length).toBe(2)
})

test('while quiet, sitting still is no break, however long', async () => {
	// The person uses the computer for 1 minute. Then there is no input from the person and no work from the main loop.
	const w = world({ idle: inputs(steady(T0, T0 + MINUTE)) })
	const pomodoro = start(w)
	await w.set(T0 + MINUTE)
	await pomodoro.command('quiet')
	await w.set(T0 + 41 * MINUTE)
	expect(w.shows.map((show) => show.label)).not.toContain('🍅 on a break')
	expect(w.label()).toBe('🍅 quiet · 1 of 4 · 25/25m')
	// When quiet stops, the instance starts to count the time without input. The alert occurs, and 3 minutes after that,
	// the person is on a break.
	await pomodoro.command('quiet')
	expect(w.notified.length).toBe(1)
	await w.set(T0 + 43 * MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 25/25m')
	await w.set(T0 + 44 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
	expect((w.store.timer as Timer).breakStart).toBe(T0 + 41 * MINUTE)
})

test('locking the screen for 3 minutes ends quiet, a gap too', async () => {
	// The person uses the computer for 5 minutes and then gives no input. The screen is locked from minute 10.
	const locked = world({
		idle: inputs(steady(T0, T0 + 5 * MINUTE)),
		locked: (now) => now >= T0 + 10 * MINUTE,
	})
	const pomodoro = start(locked)
	await locked.set(T0 + MINUTE)
	await pomodoro.command('quiet')
	await locked.set(T0 + 12 * MINUTE + 59_000)
	expect(locked.label()).toBe('🍅 quiet · 1 of 4 · 12/25m')
	await locked.set(T0 + 13 * MINUTE)
	expect(locked.label()).toBe('🍅 on a break')

	// The person closes the lid at minute 5 for 5 minutes, and uses the computer again when the lid opens. The gap was a
	// break, and quiet stays off after the person is back.
	const gap = world({
		idle: inputs([
			...steady(T0, T0 + 5 * MINUTE),
			...steady(T0 + 10 * MINUTE, T0 + 15 * MINUTE),
		]),
	})
	const closed = start(gap)
	await gap.set(T0 + MINUTE)
	await closed.command('quiet')
	await gap.set(T0 + 5 * MINUTE)
	gap.sleep(5 * MINUTE)
	// The person is back at the second tick after the sleep. The tick before the lid closed does not make a pair with a
	// tick after the sleep.
	await gap.advance(2 * TICK)
	expect(gap.label()).toBe('🍅 1 of 4 · 0/25m')
})

// The lid closed immediately after input. Thus, the last tick before the lid closed saw input.
test("a stray key on waking doesn't end the break", async () => {
	const w = world({
		idle: inputs([...steady(T0, T0 + 5 * MINUTE), T0 + 10 * MINUTE + 6_000]),
	})
	start(w)
	await w.set(T0 + 5 * MINUTE)
	w.sleep(5 * MINUTE)
	await w.advance(MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

// The last tick occurs 10 seconds or less before the lid closes. Thus, 2 minutes 30 seconds is not a break, at all
// positions between two ticks. This is correct with input before and after it, or with no input while quiet is on.
test('a lid closed for 2 minutes 30 seconds is no break, and quiet stays on', async () => {
	for (const closedAt of [5_000, 30_000, 50_000].map((s) => 10 * MINUTE + s))
		for (const [quiet, isTyping] of [
			[false, true],
			[true, true],
			[true, false],
		] as const) {
			const openedAt = T0 + closedAt + 150_000
			const w = world({
				idle: inputs(
					isTyping
						? [
								...steady(T0, T0 + closedAt),
								...steady(openedAt, T0 + 20 * MINUTE),
							]
						: steady(T0, T0 + MINUTE),
				),
			})
			const pomodoro = start(w)
			if (quiet) {
				await w.set(T0 + 2 * MINUTE)
				await pomodoro.command('quiet')
			}
			await w.set(T0 + closedAt)
			w.sleep(150_000)
			await w.set(T0 + 20 * MINUTE)
			expect(w.label()).toBe(`🍅 ${quiet ? 'quiet · ' : ''}1 of 4 · 20/25m`)
			// The tally has no break, and no pomodoro is up at this time.
			expect(w.store.tally).toBeUndefined()
			expect((w.store.timer as Timer).quietAt != null).toBe(quiet)
		}
})

// The person did not stop quiet after a meeting. Quiet started at minute 20, and it continues for one set from that
// time: 4 pomodoros and the 3 short breaks between them.
test('quiet lasts 109 minutes from when it was turned on', async () => {
	const w = world()
	const pomodoro = start(w)
	await w.set(T0 + 20 * MINUTE)
	await pomodoro.command('quiet')
	await w.set(T0 + 128 * MINUTE)
	expect(w.label()).toBe('🍅 quiet · 1 of 4 · 25/25m')
})

test('then quiet ends by itself, and the alert comes at once', async () => {
	const w = world()
	const pomodoro = start(w)
	await w.set(T0 + 20 * MINUTE)
	await pomodoro.command('quiet')
	await w.set(T0 + 129 * MINUTE)
	expect(w.notified).toEqual([
		'🍅 129 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
	])
})

// Input counts when two ticks in sequence see it. Only one tick sees a key that the person pushes one time.
test("a stray key doesn't end a break", async () => {
	const w = world({
		idle: inputs([...steady(T0, T0 + 10 * MINUTE), T0 + 14 * MINUTE]),
	})
	start(w)
	await w.set(T0 + 15 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

// The jiggler of a keep-awake app moves the mouse a small distance one time each minute. One tick sees each movement,
// but two ticks in sequence do not see it.
test("a jiggler's nudge doesn't hold off a break", async () => {
	const nudges = Array.from(
		{ length: 5 },
		(_, i) => T0 + (10 + i) * MINUTE + 12_000,
	)
	const w = world({
		idle: inputs([...steady(T0, T0 + 10 * MINUTE), ...nudges]),
	})
	start(w)
	await w.set(T0 + 14 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

// A tick sees only the input of the last 9 seconds. Thus, 2 minutes 58 is the longest time below the limit.
test.each([
	['3 minutes away is a break', 10 * MINUTE, '🍅 on a break'],
	['2 minutes 58 away is no break', 10 * MINUTE + 2_000, '🍅 1 of 4 · 13/25m'],
])('%s', async (_, lastInput, label) => {
	const w = world({ idle: inputs(steady(T0, T0 + lastInput)) })
	start(w)
	await w.set(T0 + 13 * MINUTE)
	expect(w.label()).toBe(label)
})

describe('2 minutes 40 seconds away is no break', () => {
	// The person uses the computer until minute 10, is away for 2 minutes 40 seconds, and then uses it again.
	const shortAway = async () => {
		const w = world({
			idle: inputs([
				...steady(T0, T0 + 10 * MINUTE),
				...steady(T0 + 12 * MINUTE + 40_000, T0 + 30 * MINUTE),
			]),
		})
		start(w)
		await w.set(T0 + 30 * MINUTE)
		return w
	}

	test('the pomodoro goes on to its end', async () => {
		expect((await shortAway()).label()).toBe('🍅 1 of 4 · 25/25m')
	})

	test('the tally has the pomodoro and no break', async () => {
		const w = await shortAway()
		expect((w.store.tally as TallyEntry[]).map((entry) => entry.kind)).toEqual([
			'pomodoro',
		])
	})
})

// The end of the break counts from the input that the first of the two ticks saw, not the second. Thus, the break does
// not become longer.
test('2 minutes 51 seconds away, back between two ticks, is no break', async () => {
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 10 * MINUTE),
			...steady(T0 + 12 * MINUTE + 51_000, T0 + 30 * MINUTE + 1_000),
		]),
	})
	start(w)
	await w.set(T0 + 30 * MINUTE)
	expect((w.store.tally as TallyEntry[]).map((entry) => entry.kind)).toEqual([
		'pomodoro',
	])
})

test("a reload while the person is away doesn't end their break", async () => {
	// The pomodoro started 26 minutes before, and the last input was 2 minutes before. The first tick reads this input.
	const leftAt = T0 - 2 * MINUTE
	const w = world({
		idle: inputs([leftAt]),
		seed: {
			timer: {
				blockStart: T0 - 26 * MINUTE,
				seenAt: T0 - 30_000,
				lastInput: leftAt,
			},
		},
	})
	start(w)
	await w.set(T0 + 2 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

test('without ioreg, a break is a break from every session', async () => {
	// The person used a different session 10 seconds before, at minute 20 of a pomodoro. A new session keeps that
	// pomodoro.
	const w = world({
		idle: () => null,
		seed: {
			timer: {
				blockStart: T0 - 20 * MINUTE,
				seenAt: T0 - 30_000,
				lastInput: T0 - 10_000,
			},
		},
	})
	const pomodoro = start(w)
	await w.settle()
	expect(w.label()).toBe('🍅 1 of 4 · 20/25m')

	for (let i = 0; i < 5; i++) {
		await pomodoro.prompt()
		await w.advance(MINUTE)
	}
	expect(w.notified.length).toBe(1)

	// 2 minutes without a prompt is not a break, but 3 minutes without a prompt is a break.
	await w.advance(MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 25/25m')
	await w.advance(MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

test('no alert while the screen is locked', async () => {
	const lockedAt = T0 + 24 * MINUTE + 30_000
	const w = world({
		idle: inputs(steady(T0, lockedAt)),
		locked: (now) => now >= lockedAt,
	})
	start(w)
	await w.set(T0 + 27 * MINUTE)
	expect(w.notified).toEqual([])
})

test('a short lock is nothing, a lock of 3 minutes is a break', async () => {
	// The screen is locked from 10:00 to 10:40, and the person uses the computer before and after the lock. The screen is
	// locked again from 12:00.
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 10 * MINUTE),
			...steady(T0 + 10 * MINUTE + 40_000, T0 + 12 * MINUTE),
		]),
		locked: (now) =>
			(now >= T0 + 10 * MINUTE && now < T0 + 10 * MINUTE + 40_000) ||
			now >= T0 + 12 * MINUTE,
	})
	start(w)
	await w.set(T0 + 12 * MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 12/25m')
	await w.set(T0 + 15 * MINUTE + 30_000)
	expect(w.label()).toBe('🍅 on a break')
})

// Input that occurs while the screen is locked is not seen. The input after the unlock stops the break.
test("typing the password after a lock doesn't end the break", async () => {
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 10 * MINUTE),
			...[51, 52, 53, 54, 55].map((s) => T0 + 14 * MINUTE + s * 1_000),
		]),
		locked: (now) => now >= T0 + 10 * MINUTE && now < T0 + 14 * MINUTE + 55_000,
	})
	start(w)
	await w.set(T0 + 16 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

// Keys continue to get to ioreg while the screen is locked, for example from a password with errors or from a jiggler.
test("while the screen is locked, input under it doesn't end a break", async () => {
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 10 * MINUTE),
			...steady(T0 + 13 * MINUTE + 30_000, T0 + 14 * MINUTE),
		]),
		locked: (now) => now >= T0 + 10 * MINUTE && now < T0 + 15 * MINUTE,
	})
	start(w)
	// Immediately before the unlock.
	await w.set(T0 + 14 * MINUTE + 50_000)
	expect(w.label()).toBe('🍅 on a break')
})

test("a tool result right after waking doesn't send the check-in due before the sleep", async () => {
	const w = world()
	const pomodoro = start(w)
	await w.set(T0 + 26 * MINUTE)
	w.sleep(60 * MINUTE)
	expect(await pomodoro.maybeCheckIn()).toBeNull()
})

// The first tick after a reload reads the input before the reload, and also a key from 5 minutes before. The break
// continues from the time that it started.
test('a break keeps its start through a reload', async () => {
	const w = world({
		idle: inputs([T0 - 20 * MINUTE, T0 - 5 * MINUTE]),
		seed: {
			timer: {
				seenAt: T0 - 30_000,
				lastInput: T0 - 20 * MINUTE,
				breakStart: T0 - 20 * MINUTE,
			},
		},
	})
	start(w)
	await w.settle()
	expect(w.label()).toBe('🍅 on a break')
	expect((w.store.timer as Timer).breakStart).toBe(T0 - 20 * MINUTE)
})

// This is different from a first install: the shared timer has the input of the person. Thus, only one tick sees a key
// immediately before the reload.
test("a stray key just before a reload doesn't end the break", async () => {
	const w = world({
		idle: inputs([T0 - 20 * MINUTE, T0 - 1_000]),
		seed: {
			timer: {
				seenAt: T0 - 30_000,
				lastInput: T0 - 20 * MINUTE,
				breakStart: T0 - 20 * MINUTE,
			},
		},
	})
	start(w)
	await w.settle()
	expect(w.label()).toBe('🍅 on a break')
})

// A tick while the screen is locked sees the password but does not count it. Thus, it cannot make a pair with the first
// tick after the unlock.
test("the password typed across a tick doesn't end the break", async () => {
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 10 * MINUTE),
			...[48, 50, 52, 54].map((s) => T0 + 14 * MINUTE + s * 1_000),
		]),
		locked: (now) => now >= T0 + 10 * MINUTE && now < T0 + 14 * MINUTE + 55_000,
	})
	start(w)
	await w.set(T0 + 15 * MINUTE + 5_000)
	expect(w.label()).toBe('🍅 on a break')
})

// The second tick that sees input after the unlock reads when the person was back, from the input that the first tick
// saw. Thus, a lock of approximately 2 minutes 50 seconds or less is not a break.
describe.each([
	[10 * MINUTE + 5_000, 12 * MINUTE + 5_000],
	[10 * MINUTE + 30_000, 13 * MINUTE + 5_000],
] as const)(
	'a lock from %d to %d ms in, with the person back right after it',
	(from, to) => {
		const locked = async () => {
			const w = world({
				idle: inputs([
					...steady(T0, T0 + from),
					...steady(T0 + to, T0 + 16 * MINUTE + 5_000),
				]),
				locked: (now) => now >= T0 + from && now < T0 + to,
			})
			start(w)
			await w.set(T0 + 16 * MINUTE)
			return w
		}

		test('is no break', async () => {
			expect((await locked()).shows.map((show) => show.label)).not.toContain(
				'🍅 on a break',
			)
		})

		test('leaves the pomodoro going on', async () => {
			expect((await locked()).label()).toBe('🍅 1 of 4 · 16/25m')
		})
	},
)

test("a prompt is the person's own input: it ends a break", async () => {
	// The person uses the computer until minute 10. Then the person sends a prompt at minute 14 that ioreg does not see.
	const w = world({ idle: inputs(steady(T0, T0 + 10 * MINUTE)) })
	const pomodoro = start(w)
	await w.set(T0 + 14 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
	expect((w.store.timer as Timer).breakStart).toBe(T0 + 10 * MINUTE)
	await pomodoro.prompt()
	await w.set(T0 + 15 * MINUTE)
	// The person is back at the time of the prompt.
	expect(w.label()).toBe('🍅 1 of 4 · 1/25m')
	expect((w.store.timer as Timer).lastInput).toBe(T0 + 14 * MINUTE)
})

test("the count shows the pomodoro under way and the minutes into it, held once it's up until a break", async () => {
	const w = world()
	start(w)
	await w.set(T0 + 12 * MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 12/25m')
	// After 52 minutes without a break, the first pomodoro is up. A second pomodoro does not start without a break.
	await w.set(T0 + 52 * MINUTE)
	expect(w.shows.at(-1)).toEqual({
		label: '🍅 1 of 4 · 25/25m',
		warning: '🍅 52m, time for a break',
	})
})

// In the tests that follow, the person is back each time 10 seconds after the start of a minute. Thus, the tick at that
// time is the first tick of the new pomodoro.
test("a pomodoro cut short doesn't count", async () => {
	// The person uses the computer for 20 minutes, and then is away for 4 minutes.
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 20 * MINUTE),
			...steady(T0 + 24 * MINUTE + 10_000, T0 + 30 * MINUTE),
		]),
	})
	start(w)
	await w.set(T0 + 24 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
	await w.set(T0 + 25 * MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 0/25m')
})

test('a short break keeps the set, 15 minutes away starts a new one', async () => {
	for (const [away, label] of [
		[4, '🍅 2 of 4 · 0/25m'],
		[10, '🍅 2 of 4 · 0/25m'],
		[16, '🍅 1 of 4 · 0/25m'],
	] as const) {
		// The person uses the computer for 25 minutes, and then is away.
		const backAt = T0 + (25 + away) * MINUTE + 10_000
		const w = world({
			idle: inputs([
				...steady(T0, T0 + 25 * MINUTE),
				...steady(backAt, backAt + 5 * MINUTE),
			]),
		})
		start(w)
		await w.set(backAt - 10_000)
		expect(w.label()).toBe('🍅 on a break')
		await w.set(backAt + 50_000)
		expect(w.label()).toBe(label)
	}
})

test("after the fourth the alert asks for the long break, and a short break doesn't end the set", async () => {
	// Cycles of 30 minutes: the person uses the computer for 26 minutes and is away for 4 minutes. After the fifth cycle,
	// the person is away for 15 minutes.
	const at = (minutes: number) => T0 + minutes * MINUTE
	const w = world({
		idle: inputs([
			...steady(at(0), at(26)),
			...[1, 2, 3, 4].flatMap((round) =>
				steady(at(30 * round) + 10_000, at(30 * round + 26)),
			),
			...steady(at(161) + 10_000, at(165)),
		]),
	})
	start(w)
	const short =
		'🍅 25 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.'
	const long =
		'🍅 25 minutes without a break. You completed your set of 4 pomodoros. Start a break of 15 to 30 minutes.'
	await w.set(at(116))
	expect(w.notified).toEqual([short, short, short, long])
	expect(w.shows.at(-1)?.warning).toBe('🍅 25m, time for a long break')
	await w.set(at(121))
	expect(w.label()).toBe('🍅 5 of 4 · 0/25m')
	await w.set(at(146))
	expect(w.notified).toEqual([short, short, short, long, long])
	await w.set(at(162))
	expect(w.label()).toBe('🍅 1 of 4 · 0/25m')
})

test('a closed lid for 15 minutes or more is a long break', async () => {
	for (const [closed, label] of [
		[20, '🍅 1 of 4 · 0/25m'],
		[5, '🍅 2 of 4 · 0/25m'],
	] as const) {
		// The person uses the computer for 30 minutes, closes the lid, and uses the computer again when the lid opens.
		const openedAt = T0 + (30 + closed) * MINUTE
		const w = world({
			idle: inputs([
				...steady(T0, T0 + 30 * MINUTE),
				...steady(openedAt, openedAt + 5 * MINUTE),
			]),
		})
		start(w)
		await w.set(T0 + 30 * MINUTE)
		expect(w.label()).toBe('🍅 1 of 4 · 25/25m')
		w.sleep(closed * MINUTE)
		await w.advance(MINUTE)
		expect(w.label()).toBe(label)
	}
})

// The break starts at the last input before the lid closed.
test('a lid closed right after a pomodoro keeps it, and under 15 minutes keeps the set', async () => {
	for (const [closedAt, closed] of [
		[25 * MINUTE + 10_000, 5],
		[30 * MINUTE + 10_000, 14.5],
	] as const) {
		const openedAt = T0 + closedAt + closed * MINUTE
		const w = world({
			idle: inputs([
				...steady(T0, T0 + closedAt),
				...steady(openedAt, openedAt + 5 * MINUTE),
			]),
		})
		start(w)
		await w.set(T0 + closedAt)
		w.sleep(closed * MINUTE)
		await w.advance(MINUTE)
		expect(w.label()).toBe('🍅 2 of 4 · 0/25m')
	}
})

test('no session open for 15 minutes or more is a long break', async () => {
	for (const [gap, label] of [
		[20, '🍅 1 of 4 · 0/25m'],
		[5, '🍅 3 of 4 · 0/25m'],
	] as const) {
		// The set has one completed pomodoro. When the last session closed, the next stretch was 45 minutes long.
		const closedAt = T0 - gap * MINUTE
		const w = world({
			seed: {
				timer: {
					blockStart: closedAt - 45 * MINUTE,
					done: 1,
					seenAt: closedAt,
					lastInput: closedAt,
				},
			},
		})
		start(w)
		// The person is back at the second tick that sees input.
		await w.advance(TICK)
		expect(w.label()).toBe(label)
	}
})

test('the check-in at the end of a set asks for the long break, and after 100 minutes straight for a short one', async () => {
	// Cycles of 30 minutes: the person uses the computer for 26 minutes and is away for 4 minutes.
	const at = (minutes: number) => T0 + minutes * MINUTE
	const w = world({
		idle: inputs([
			...steady(at(0), at(26)),
			...[1, 2, 3].flatMap((round) =>
				steady(at(30 * round) + 10_000, at(30 * round + 26)),
			),
		]),
	})
	const pomodoro = start(w)
	await w.set(at(26))
	expect((await pomodoro.maybeCheckIn())?.checkIn).toEndWith(
		'Tell the user to start a break.',
	)
	// The fourth pomodoro of the set is up.
	await w.set(at(116))
	expect((await pomodoro.maybeCheckIn())?.checkIn).toEndWith(
		'Tell the user to start a break of 15 to 30 minutes. The user completed a set of 4 pomodoros.',
	)

	// 100 minutes without a break is one pomodoro, not a set. Thus, the alert and the check-in tell the person to start a
	// short break.
	const straight = world()
	const long = start(straight)
	await straight.set(at(101))
	expect((await long.maybeCheckIn())?.checkIn).toEndWith(
		'Tell the user to start a break.',
	)
	expect(straight.notified.at(-1)).toBe(
		'🍅 100 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
	)
})

test('a timer stored by 0.6 still loads', async () => {
	const w = world({
		seed: {
			timer: {
				blockStart: T0 - 10 * MINUTE,
				seenAt: T0,
				alertedAt: 0,
				lastInput: T0,
			},
		},
	})
	start(w)
	await w.settle()
	expect(w.label()).toBe('🍅 1 of 4 · 10/25m')
})

// A break that a tick found before the first input (at 0, not on macOS) started a long time before. After that break, a
// set at its second pomodoro starts again.
test('a break from 0 is a long one', () => {
	const now = T0 + 20 * MINUTE
	const { effects } = tick(
		{ awaitingSummary: false, lastInput: now - 10_000 },
		{
			now,
			timer: {
				blockStart: T0 - 30 * MINUTE,
				done: 1,
				seenAt: now - TICK,
				lastInput: 0,
				breakStart: 0,
			},
			isLocked: false,
		},
		DEFAULTS,
		'en',
	)
	expect(effects).toContainEqual({
		type: 'show',
		label: '🍅 1 of 4 · 0/25m',
		warning: undefined,
	})
})

// In the label, the word "pomodoro" is the name of the software, in all languages.
test('without the emoji, the footer says pomodoro in Russian and Chinese too', async () => {
	for (const [language, label] of [
		['ru', 'pomodoro 1 из 4 · 1/25 мин'],
		['zh', 'pomodoro 1/4 · 1/25分钟'],
	] as const) {
		const w = world()
		start(w, { emoji: false }, { language })
		await w.advance(MINUTE)
		expect(w.label()).toBe(label)
	}
})

test('without the emoji, the warning has no tomato', async () => {
	const w = world()
	start(w, { emoji: false })
	await w.advance(25 * MINUTE)
	expect(w.shows.at(-1)?.warning).toBe('25m, time for a break')
})

test('without the emoji, the alert has no tomato', async () => {
	const w = world()
	start(w, { emoji: false })
	await w.advance(25 * MINUTE)
	expect(w.notified).toEqual([
		'25 minutes without a break. Stand and look away from the screen for 3 to 5 minutes.',
	])
})

test('without the emoji, the line that tells the person about the check-in has no tomato', async () => {
	const w = world()
	const pomodoro = start(w, { emoji: false })
	await w.advance(26 * MINUTE)
	expect((await pomodoro.maybeCheckIn())?.notice).toBe(
		'Pomodoro: told the agent your pomodoro is up.',
	)
})
