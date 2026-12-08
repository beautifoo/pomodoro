import { describe, expect, test } from 'bun:test'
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
// 9:00 local time on the day after T0's, and `minutes` after it: the tally's days are local time.
const NINE = new Date(T0 + DAY).setHours(9, 0, 0, 0)
const nine = (minutes: number) => NINE + minutes * MINUTE

// Claude Code checks its settings against plugin.json, and both agents go through settingsFrom, which must agree.
test("plugin.json's defaults are settingsFrom's", () => {
	expect(
		Object.fromEntries(
			Object.entries(plugin.userConfig).map(([key, f]) => [key, f.default]),
		),
	).toEqual(DEFAULTS)
	expect(settingsFrom({})).toEqual(DEFAULTS)
})

// Claude Code's /config draws plugin.json's rows, which the plugin relabels in the person's language.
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

// Both agents list /pomodoro with this, so neither can fall back on English.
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
	// In the person's language, where it's known (Pi).
	expect(settingsFrom({ sound: 1 }, 'it')).toEqual({
		problems: ['sound deve essere true o false'],
	})
	expect(settingsFrom(null, 'de')).toEqual({
		problems: ['die Datei muss ein JSON-Objekt enthalten'],
	})
})

type Pending = { at: number; every?: number; fn: () => void }

// An agent in memory: a clock at T0, the store (open to the test, which ages it to stand for a stretch with no tick),
// ioreg reporting `idle(now)` (null: no ioreg) and whether the screen is `locked(now)`, the agent's own alert, and what
// the host was asked to do.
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
	// A Set iterates in the order of adding, so of two timers due at once the one set first fires first.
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
			// Indented, as ioreg prints it.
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

	// Moves the clock to `to`, firing each timer due on the way at its own time. Every call to the host resolves at
	// once, so what a timer started (a tick) is done by the next turn of the event loop.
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
		// A sleeping Mac: the clock moves on, and every timer with it, firing nothing.
		sleep: (ms: number) => {
			now += ms
			for (const pending of timers) pending.at += ms
		},
		pending: () => timers.size,
		label: () => shows.at(-1)?.label,
	}
}

type World = ReturnType<typeof world>

// An instance on the world's host, started as in a terminal session.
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

// ioreg's idle time for input at each of `times`: since the latest at or before `now`, or since long before the first.
const inputs = (times: number[]) => (now: number) =>
	now - Math.max(T0 - DAY, ...times.filter((at) => at <= now))

// Input every 2 seconds from `from` to `to`, as in steady use.
const steady = (from: number, to: number) =>
	Array.from({ length: (to - from) / 2_000 + 1 }, (_, i) => from + i * 2_000)

// The chimes the alerts ran.
const sounds = (w: World) => w.runs.filter(([command]) => command === 'afplay')

const texts = (checkIns: unknown) => (checkIns as CheckIn[]).map((c) => c.text)

// An instance 26 minutes into a pomodoro, which has given its check-in.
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
	// Ghostty shows the banner of the tab in front for a few seconds only, and a Focus silences it: each alert also chimes.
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

	// Asleep for 10 minutes, and the keyboard was touched on waking: the pomodoro up before it counts.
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

	// Back at work: the second pomodoro of the set, alerting 25 minutes after the return.
	await w.set(T0 + 29 * MINUTE)
	expect(w.label()).toBe('🍅 2 of 4 · 0/25m')
	await w.advance(24 * MINUTE)
	expect(w.notified.length).toBe(1)
	await w.advance(MINUTE)
	expect(w.notified.length).toBe(2)
})

test('a gap with no tick (sleep, no session open) counts as a break', async () => {
	// The last tick a minute before keeps the pomodoro; one 3 minutes before is a gap.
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

describe('stop cancels the clock, and no tick runs after it', () => {
	// The clock before and after the stop, and what was shown and run then, 10 minutes later.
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

// Stopped while its first tick is under way: that tick carries out nothing, so a session that took its place doesn't see
// its count.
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

	// No prompt before the first tick: nothing to say the person was there, nor how long they were away. Each label once,
	// as it changed.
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

	// A reload (a /config change): the session's next instance gets what this one kept.
	pomodoro.stop()
	const reloaded = start(w, {}, { kept: w.keeps[0] })
	await w.settle()
	expect(await reloaded.maybeCheckIn()).toBeNull()
	// Still no break 25 minutes later: no next pomodoro, so no second check-in.
	await w.advance(25 * MINUTE)
	expect(await reloaded.maybeCheckIn()).toBeNull()
	expect(w.keeps).toEqual([T0 + 25 * MINUTE])
})

// 0.7.0 gave a check-in every 25 minutes: the one it kept, the second of this stretch, stands for this pomodoro's.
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
	// 26 minutes in, then away for 6.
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
	// A summary before the check-in, the check-in, replies with and without one, and another tool result.
	const replied = async () => {
		const w = world()
		const pomodoro = start(w)
		// No summary is awaited before the check-in.
		await pomodoro.reply('Pomodoro: early.')
		await w.advance(26 * MINUTE)
		const maybeNote = await pomodoro.maybeCheckIn()
		await pomodoro.reply('Wrote a.txt.')
		await pomodoro.reply('Done.\n\nPomodoro: on the goal.')
		await pomodoro.reply('Pomodoro: again.')
		// Only the tool result that carries the check-in starts a wait.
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
	// A log from 2 days ago and yesterday, and today's summary.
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

// A world whose clock starts at `at`.
function worldAt(at: number, options: Parameters<typeof world>[0] = {}) {
	const w = world(options)
	w.sleep(at - T0)
	return w
}

test('the tally counts pomodoros, long breaks, late breaks and the longest stretch', async () => {
	// In use for 75 minutes, one pomodoro and a late break, away for 4, in use for 26, away for 20, and in use again.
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

// The stretch before it is 30 minutes or more.
test('a break 5 minutes or more after the pomodoro is up is late', async () => {
	for (const [length, late] of [
		[29, '0 late breaks'],
		[30, '1 late break'],
	] as const) {
		// In use for `length` minutes, away for 4, and in use again.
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

// The tally counts what the set counts: the pomodoro up while the person was already away doesn't.
test('a pomodoro cut short by a break is not in the tally', async () => {
	// In use for 23 minutes, away for 5, and in use again.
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

test("the night before the first pomodoro is no long break, and its stretch not the day's longest", async () => {
	// The evening before, in use from 20:00 to 20:50, then the lid closed for the night. In use from 8:00 to 8:45:30,
	// away for 20 minutes, and in use again.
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
	// From 23:25, in use for 27 minutes, then the lid closed for the night, and in use from 8:00.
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

// The tick that ends the break counts it, as the set does.
test('a pomodoro up just before the lid closed counts, though no tick saw it', async () => {
	// 24 minutes 30 into a pomodoro, in use for 40 seconds more, then the lid closed for 10 minutes, and in use again.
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

// The tick that counts a pomodoro stores the timer with it counted, and the one that ends a break without the break:
// the other session's has neither to add.
test('two sessions add each pomodoro and each break to the tally once', async () => {
	// In use for 25 minutes, away for 4, and in use again.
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
		// Back at the first of the two ticks that saw input.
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

// Yesterday from its first minute, and nothing from the day before.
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

// Zurich's 25 October 2026 has 25 hours, so its first minute is more than 2 days before the next day's last.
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
	// Off: a tick at once, which alerts and makes the check-in due.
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

// Even when the last alert was a minute before quiet began.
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
	// In use for a minute, then nothing from the person or the main agent.
	const w = world({ idle: inputs(steady(T0, T0 + MINUTE)) })
	const pomodoro = start(w)
	await w.set(T0 + MINUTE)
	await pomodoro.command('quiet')
	await w.set(T0 + 41 * MINUTE)
	expect(w.shows.map((show) => show.label)).not.toContain('🍅 on a break')
	expect(w.label()).toBe('🍅 quiet · 1 of 4 · 25/25m')
	// Once it's off, sitting still counts from then: the alert, and 3 minutes later a break.
	await pomodoro.command('quiet')
	expect(w.notified.length).toBe(1)
	await w.set(T0 + 43 * MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 25/25m')
	await w.set(T0 + 44 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
	expect((w.store.timer as Timer).breakStart).toBe(T0 + 41 * MINUTE)
})

test('locking the screen for 3 minutes ends quiet, a gap too', async () => {
	// In use for 5 minutes, then sitting still, and the screen locked from 10.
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

	// The lid closed at 5 minutes for 5, and in use again from when it opens: the gap was a break, and quiet stays off
	// after the return.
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
	// Back at the second tick after waking: the tick before the lid closed pairs with none after it.
	await gap.advance(2 * TICK)
	expect(gap.label()).toBe('🍅 1 of 4 · 0/25m')
})

// The lid closed right after typing, so the last tick before it saw input.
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

// The last tick comes up to 10 seconds before the lid closes, so 2 minutes 30 seconds is no break wherever it falls,
// typing around it or sitting still with quiet on.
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
			// No break in the tally, and no pomodoro up yet.
			expect(w.store.tally).toBeUndefined()
			expect((w.store.timer as Timer).quietAt != null).toBe(quiet)
		}
})

// Quiet forgotten after a meeting: on 20 minutes in, it lasts a set from then, 4 pomodoros and the 3 short breaks between.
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

// Input counts once two ticks in a row saw it: a single key is seen by one.
test("a stray key doesn't end a break", async () => {
	const w = world({
		idle: inputs([...steady(T0, T0 + 10 * MINUTE), T0 + 14 * MINUTE]),
	})
	start(w)
	await w.set(T0 + 15 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

// A keep-awake app's jiggler nudges the mouse once a minute: one tick sees each nudge, never two in a row.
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

test('3 minutes away is a break, 2 minutes 59 is not', async () => {
	// In use to 10 minutes in.
	const w = world({ idle: inputs(steady(T0, T0 + 10 * MINUTE)) })
	const pomodoro = start(w)
	await w.set(T0 + 12 * MINUTE + 59_000)
	await pomodoro.tick()
	expect(w.label()).toBe('🍅 1 of 4 · 12/25m')
	await w.set(T0 + 13 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
})

describe('2 minutes 40 seconds away is no break', () => {
	// In use to 10 minutes in, away for 2 minutes 40 seconds, then in use again.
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

// The return counts from the input the first of the two ticks saw, not the second, so it doesn't make the break longer.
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
	// 26 minutes into a pomodoro, last input 2 minutes ago: the first tick reads it.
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
	// Another session was in use 10 seconds ago, 20 minutes into a pomodoro: a fresh session keeps that pomodoro.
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

	// 2 minutes without a prompt is no break, 3 are.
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
	// Locked from 10:00 to 10:40, in use around it, and locked again from 12:00.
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

// Input under the lock screen isn't seen; the input after the unlock ends the break.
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

// Keys still reach ioreg under the lock screen: a fumbled password, a jiggler.
test("while the screen is locked, input under it doesn't end a break", async () => {
	const w = world({
		idle: inputs([
			...steady(T0, T0 + 10 * MINUTE),
			...steady(T0 + 13 * MINUTE + 30_000, T0 + 14 * MINUTE),
		]),
		locked: (now) => now >= T0 + 10 * MINUTE && now < T0 + 15 * MINUTE,
	})
	start(w)
	// Just before the unlock.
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

// The first tick after a reload reads the input before it, a key 5 minutes ago too: the break goes on from when it began.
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

// Unlike a first install, the shared timer already holds the person's input: a key just before the reload is one tick's.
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

// A tick under the lock sees the password but doesn't count it, so it can't pair with the first unlocked tick.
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

// The second unlocked tick that sees input reads the return, from the input the first saw, so a lock of up to about 2 minutes 50
// seconds is no break.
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
	// In use to 10 minutes in, then a prompt at 14 that ioreg doesn't see.
	const w = world({ idle: inputs(steady(T0, T0 + 10 * MINUTE)) })
	const pomodoro = start(w)
	await w.set(T0 + 14 * MINUTE)
	expect(w.label()).toBe('🍅 on a break')
	expect((w.store.timer as Timer).breakStart).toBe(T0 + 10 * MINUTE)
	await pomodoro.prompt()
	await w.set(T0 + 15 * MINUTE)
	// Back at the prompt.
	expect(w.label()).toBe('🍅 1 of 4 · 1/25m')
	expect((w.store.timer as Timer).lastInput).toBe(T0 + 14 * MINUTE)
})

test("the count shows the pomodoro under way and the minutes into it, held once it's up until a break", async () => {
	const w = world()
	start(w)
	await w.set(T0 + 12 * MINUTE)
	expect(w.label()).toBe('🍅 1 of 4 · 12/25m')
	// 52 minutes straight: the first pomodoro is up, and no second starts without a break.
	await w.set(T0 + 52 * MINUTE)
	expect(w.shows.at(-1)).toEqual({
		label: '🍅 1 of 4 · 25/25m',
		warning: '🍅 52m, time for a break',
	})
})

// Each return below comes 10 seconds into a minute, so the tick then is the first of the new pomodoro.
test("a pomodoro cut short doesn't count", async () => {
	// In use for 20 minutes, then away for 4.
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
		// In use for 25 minutes, then away.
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
	// Rounds of 30 minutes, in use for 26 and away for 4; after the fifth, away for 15.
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
		// In use for 30 minutes, then the lid closed, and in use again from when it opens.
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

// The break begins at the last input before the lid closed.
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
		// One pomodoro of the set done, and 45 minutes into the next stretch when the last session closed.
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
		// Back at the second tick that sees input.
		await w.advance(TICK)
		expect(w.label()).toBe(label)
	}
})

test('the check-in at the end of a set asks for the long break, and after 100 minutes straight for a short one', async () => {
	// Rounds of 30 minutes, in use for 26 and away for 4.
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

	// 100 minutes straight is one pomodoro, not a set: the alert and the check-in ask for a short break.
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

// A break found before any input (at 0, off macOS) began long ago: back from it, a set two pomodoros in starts over.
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

// The word is the product's name, in every language.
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
