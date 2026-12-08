# Input counts at two ticks in a row

_This removes the cost [ADR 0004](0004-any-input-read-at-each-tick.md) accepted, a mouse jiggler holding off every break, and no longer counts a single stray key._

Since ADR 0004 any input counted, so a keep-awake app's jiggler, which nudges the mouse once a minute, held off every break and kept the alert repeating at an empty desk, and a single stray key ended a break. Input now counts once two ticks in a row saw it. A tick saw input when the idle time is under 9 seconds, a second under the tick's 10, so a nudge or a key is new at one tick only: a nudge once a minute never fills two ticks in a row, nor does a single key. A tick under the lock screen sees none, so the password alone never counts, and a tick before a gap, such as a closed lid, never pairs with one after it. On a first install, when the shared timer has no input yet, the first tick's counts at once. Off macOS no idle time is read, so nothing changes there.

## Considered Options

- **A longer run**, such as 3 ticks in a row, or a level from 0 to 3 that goes up and down with them: it reads the return later still, and 2 ticks already never pair a nudge once a minute.
- **Skip input that software posted**, by the "UserIsActive" assertion `pmset -g assertions` prints, which names a jiggler's nudge a `tickle.nxevent`: exact for the jiggler, and it kept a stray key next to a nudge from making two ticks in a row. But its line is undocumented, and Universal Control typing from another Mac might show as posted too, which nobody had seen either way. Lorenzo dropped it rather than risk false breaks there.
- **The keyboard's own last-event time**: a posted nudge never touches it, but trackpad and mouse use wouldn't count.

With a jiggler running, a stray key in the tick next to a nudge makes two in a row and ends a break, about 3 times in 10. The return from a break is read 10 to 20 seconds late, at the second tick, but counts from the input the first tick saw, so the break keeps its length. Input 20 seconds or more apart, as scrolling every 20 or 30 seconds while reading, doesn't hold off a break.
