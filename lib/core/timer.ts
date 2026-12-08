// The shared timer, and what each change to it keeps. A change that writes the whole timer names every field, so a new
// field doesn't compile until each says whether it keeps it.

// Shared by every open session through the agent's store: one pomodoro per person, not per session. `blockStart` is when
// the stretch of work since the last break began, `done` the pomodoros of the set before it, `lastInput` the person's
// own (while quiet, the person is there until a tick sees the screen locked),
// `breakStart` when the break under way began, `quietAt` when /pomodoro quiet was turned on, while it's on; `counted`
// whether the pomodoro of this stretch is already in the tally.
export interface Timer {
	blockStart?: number
	done?: number
	seenAt?: number
	alertedAt?: number
	lastInput?: number
	breakStart?: number
	quietAt?: number
	counted?: boolean
}

// Every field of `T`, each named even when it's undefined.
type Every<T> = { [K in keyof Required<T>]: T[K] }

// A tick's time, and the person's last input then.
interface Seen {
	now: number
	lastInput: number
}

// A break, under way or begun at the person's last input. The stretch before it, the set, the last alert and the tally's
// count are kept for the return, which may find it was none; quiet isn't.
export const onBreak = (
	timer: Timer,
	{ now, lastInput }: Seen,
): Every<Timer> => ({
	blockStart: timer.blockStart,
	done: timer.done,
	seenAt: now,
	alertedAt: timer.alertedAt,
	lastInput,
	breakStart: timer.breakStart ?? lastInput,
	quietAt: undefined,
	counted: timer.counted ?? false,
})

// What a tick off a break found: the stretch since the last break, the set before it, the last alert, whether it's
// quiet, and whether the pomodoro of the stretch is in the tally.
interface Working extends Seen {
	blockStart: number
	done: number
	alertedAt: number
	quiet: boolean
	counted: boolean
}

// A tick off a break: the break under way, if any, is over, whether the person came back from it or it was none.
export const working = (
	timer: Timer,
	{ now, lastInput, blockStart, done, alertedAt, quiet, counted }: Working,
): Every<Timer> => ({
	blockStart,
	done,
	seenAt: now,
	alertedAt,
	lastInput,
	breakStart: undefined,
	quietAt: quiet ? timer.quietAt : undefined,
	counted,
})

// /pomodoro quiet, on or off. Off, it forgets the last alert, so a break due alerts at once, even within 5 minutes of it.
export const quietToggled = (timer: Timer, now: number): Timer =>
	timer.quietAt != null
		? { ...timer, quietAt: undefined, alertedAt: undefined }
		: { ...timer, quietAt: now }
