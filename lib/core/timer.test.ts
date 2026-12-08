import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { onBreak, quietToggled, type Timer, working } from './timer'

const T0 = 1_700_000_000_000
const MINUTE = 60_000

// All the fields of the timer. If the timer gets a new field, the type check fails until you add the field here too.
const fields = {
	blockStart: fc.nat(),
	done: fc.nat({ max: 8 }),
	seenAt: fc.nat(),
	alertedAt: fc.nat(),
	lastInput: fc.nat(),
	breakStart: fc.nat(),
	quietAt: fc.nat(),
	counted: fc.boolean(),
} as const satisfies { [K in keyof Required<Timer>]: fc.Arbitrary<Timer[K]> }
// Two timers: one as a version possibly stored it (with some of its fields or with none), and one with all its fields.
const stored = fc.record(fields, { requiredKeys: [] })
const full = fc.record(fields)
// The time of a tick, and the last input of the person at that time. When there is no break, the tick also has the data
// that it found.
const presence = { now: fc.nat(), lastInput: fc.nat() }
const seen = fc.record(presence)
const found = fc.record({
	...presence,
	blockStart: fc.nat(),
	done: fc.nat({ max: 8 }),
	alertedAt: fc.nat(),
	quiet: fc.boolean(),
	counted: fc.boolean(),
})
// The sorted fields of the timer.
const FIELDS = [
	'alertedAt',
	'blockStart',
	'breakStart',
	'counted',
	'done',
	'lastInput',
	'quietAt',
	'seenAt',
]

test('a break ends quiet', () => {
	const timer = onBreak(
		{ blockStart: T0, seenAt: T0 + 20 * MINUTE, quietAt: T0 },
		{
			now: T0 + 24 * MINUTE,
			lastInput: T0 + 21 * MINUTE,
		},
	)
	expect(timer.quietAt).toBeUndefined()
})

test("a first break, with nothing stored, begins at the person's last input", () => {
	expect(onBreak({}, { now: T0 + 4 * MINUTE, lastInput: T0 })).toEqual({
		blockStart: undefined,
		done: undefined,
		seenAt: T0 + 4 * MINUTE,
		alertedAt: undefined,
		lastInput: T0,
		breakStart: T0,
		quietAt: undefined,
		counted: false,
	})
})

test('whatever the timer, a break ends quiet', () => {
	fc.assert(
		fc.property(stored, seen, (timer, tick) => {
			expect(onBreak(timer, tick).quietAt).toBeUndefined()
		}),
	)
})

test('whatever the timer, a break keeps the stretch, the set, the last alert and the tally', () => {
	fc.assert(
		fc.property(full, seen, (timer, tick) => {
			const { blockStart, done, alertedAt, counted } = onBreak(timer, tick)
			expect({ blockStart, done, alertedAt, counted }).toEqual({
				blockStart: timer.blockStart,
				done: timer.done,
				alertedAt: timer.alertedAt,
				counted: timer.counted,
			})
		}),
	)
})

test('a break already under way keeps its start, whatever the tick', () => {
	fc.assert(
		fc.property(full, seen, (timer, tick) => {
			expect(onBreak(timer, tick).breakStart).toBe(timer.breakStart)
		}),
	)
})

test('a break writes exactly the timer, less any field an older version left', () => {
	fc.assert(
		fc.property(stored, seen, (timer, tick) => {
			const older = { ...timer, checkInAt: T0, agentAt: T0 }
			expect(Object.keys(onBreak(older, tick)).sort()).toEqual(FIELDS)
		}),
	)
})

test('coming back from a break clears it', () => {
	const timer = working(
		{ blockStart: T0, breakStart: T0 + 21 * MINUTE },
		{
			now: T0 + 30 * MINUTE,
			lastInput: T0 + 30 * MINUTE,
			blockStart: T0 + 29 * MINUTE,
			done: 0,
			alertedAt: 0,
			quiet: false,
			counted: false,
		},
	)
	expect(timer.breakStart).toBeUndefined()
})

test('whatever the timer, a tick off a break clears the break under way', () => {
	fc.assert(
		fc.property(stored, found, (timer, tick) => {
			expect(working(timer, tick).breakStart).toBeUndefined()
		}),
	)
})

test('a tick off a break writes exactly the timer, less any field an older version left', () => {
	fc.assert(
		fc.property(stored, found, (timer, tick) => {
			const older = { ...timer, checkInAt: T0, agentAt: T0 }
			expect(Object.keys(working(older, tick)).sort()).toEqual(FIELDS)
		}),
	)
})

test('turning quiet off forgets the last alert and when it began', () => {
	expect(quietToggled({ quietAt: T0, alertedAt: T0 }, T0 + MINUTE)).toEqual({
		quietAt: undefined,
		alertedAt: undefined,
	})
})

test('turning quiet on keeps the last alert and notes when', () => {
	expect(quietToggled({ alertedAt: T0 }, T0 + MINUTE)).toEqual({
		quietAt: T0 + MINUTE,
		alertedAt: T0,
	})
})

// A timer that was stored while quiet was on, and one that was stored while quiet was off, each with random other
// fields.
const quiet = stored.map((timer) => ({
	...timer,
	quietAt: timer.quietAt ?? T0,
}))
const notQuiet = stored.map((timer) => ({ ...timer, quietAt: undefined }))

test('toggling quiet twice gives back the same quiet', () => {
	fc.assert(
		fc.property(stored, fc.nat(), (timer, now) => {
			expect(quietToggled(quietToggled(timer, now), now).quietAt != null).toBe(
				timer.quietAt != null,
			)
		}),
	)
})

test('whatever the timer, turning quiet off forgets the last alert', () => {
	fc.assert(
		fc.property(quiet, fc.nat(), (timer, now) => {
			expect(quietToggled(timer, now).alertedAt).toBeUndefined()
		}),
	)
})

test('whatever the timer, turning quiet off forgets when it began', () => {
	fc.assert(
		fc.property(quiet, fc.nat(), (timer, now) => {
			expect(quietToggled(timer, now).quietAt).toBeUndefined()
		}),
	)
})

test('whatever the timer, turning quiet on keeps the last alert', () => {
	fc.assert(
		fc.property(notQuiet, fc.nat(), (timer, now) => {
			expect(quietToggled(timer, now).alertedAt).toBe(timer.alertedAt)
		}),
	)
})

test('whatever the timer, turning quiet on notes when', () => {
	fc.assert(
		fc.property(notQuiet, fc.nat(), (timer, now) => {
			expect(quietToggled(timer, now).quietAt).toBe(now)
		}),
	)
})

test('toggling quiet keeps everything but when it began and the last alert', () => {
	fc.assert(
		fc.property(stored, fc.nat(), (timer, now) => {
			const left = { quietAt: undefined, alertedAt: undefined }
			expect({ ...quietToggled(timer, now), ...left }).toEqual({
				...timer,
				...left,
			})
		}),
	)
})

test('whatever the timer, a tick off a break keeps when quiet began while quiet, and forgets it after', () => {
	fc.assert(
		fc.property(full, found, (timer, tick) => {
			expect(working(timer, tick).quietAt).toBe(
				tick.quiet ? timer.quietAt : undefined,
			)
		}),
	)
})
