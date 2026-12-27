// The shared timer, and the fields that each change to it keeps. A change that writes the full timer names all fields.
// Thus, the code does not compile with a new field until each change tells if it keeps that field.

// All open sessions read and write it through the store of the agent: one pomodoro for each person, not for each
// session. `blockStart` is the start of the work since the last break, and `done` is the number of pomodoros of the set
// before it. `lastInput` is the last input of the person (while quiet is on, the person is there until a tick sees the
// screen locked). `breakStart` is the start of the break in progress. `quietAt` is the time when /pomodoro quiet
// started quiet, while quiet is on. `counted` tells if the pomodoro of this stretch is completed, thus in the tally.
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

// All fields of `T`. The object must name each field, also when its value is undefined.
type Every<T> = { [K in keyof Required<T>]: T[K] }

// The time of a tick, and the last input of the person at that time.
interface Seen {
	now: number
	lastInput: number
}

// A break: the break in progress, or a break that started at the last input of the person. For the time when the person
// is back, the timer keeps the stretch before the break, the set, the last alert and the tally count. Then, possibly
// the instance finds that there was no break. Quiet does not stay on.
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

// The data that a tick found when the person is not on a break. It has the stretch since the last break, the set before
// it and the last alert. It also tells if quiet is on, and if the pomodoro of the stretch is in the tally.
interface Working extends Seen {
	blockStart: number
	done: number
	alertedAt: number
	quiet: boolean
	counted: boolean
}

// A tick when the person is not on a break. If there is a break in progress, it stops: the person is back from it, or
// it was not a break.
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

// /pomodoro quiet, which starts or stops quiet. When it stops quiet, it removes the time of the last alert. Thus, if it
// is time for a break, the alert comes immediately, also less than 5 minutes after the last alert.
export const quietToggled = (timer: Timer, now: number): Timer =>
	timer.quietAt != null
		? { ...timer, quietAt: undefined, alertedAt: undefined }
		: { ...timer, quietAt: now }
