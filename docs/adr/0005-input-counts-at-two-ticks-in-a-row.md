# Input counts at two ticks in a row

_This decision removes the bad result that [ADR 0004](0004-any-input-read-at-each-tick.md) accepted: a mouse jiggler that prevents all breaks. Also, after this decision, one accidental key does not count._

With ADR 0004, all input counted. Thus, the jiggler of a keep-awake app, which moves the mouse one time each minute, prevented all breaks, and the alert continued to come at an empty desk. Also, one accidental key stopped a break.

The decision: input counts when two ticks in a row see it. A tick sees input when the idle time is less than 9 seconds, one second less than the 10 seconds of the tick. Thus, a nudge or a key is new at only one tick. A nudge that occurs one time each minute, or one key, does not occur at two ticks in a row. When the lock screen shows, a tick sees no input. Thus, the input of the password does not count, and a tick before a gap (for example, a closed lid) does not make a pair with a tick after the gap.

On a first install, when the shared timer has no input at this time, the input of the first tick counts immediately. On other systems, the plugin does not read the idle time. Thus, there is no change on these systems.

## Considered Options

- **A longer run**, for example 3 ticks in a row, or a level from 0 to 3 that increases and decreases with them: the plugin then sees the end of a break after a longer time. But 2 ticks are sufficient, because nudges one time each minute do not make a pair.
- **Skip input that software posted**, from the "UserIsActive" assertion that `pmset -g assertions` prints. This assertion gives the nudge of a jiggler the name `tickle.nxevent`. It is accurate for the jiggler, and it prevented two ticks in a row from an accidental key adjacent to a nudge. But its line has no documentation. Also, keys that you type through Universal Control from a different Mac can possibly show as posted, and no person saw if this occurs or not. Lorenzo removed this alternative to prevent the risk of incorrect breaks there.
- **The keyboard's own last-event time**: a posted nudge does not change it, but the plugin then does not count trackpad and mouse input.

When a jiggler runs, an accidental key in the tick adjacent to a nudge makes two ticks in a row and stops a break, approximately 3 times in 10. The plugin sees the end of a break 10 to 20 seconds after the person is back, at the second tick. But the end of the break is at the input that the first tick saw. Thus, the break keeps its length. Input at intervals of 20 seconds or more does not prevent a break, for example when you read and scroll at intervals of 20 or 30 seconds.
