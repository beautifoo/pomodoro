# Input software posted is no presence, nor is a stray key

_This removes the cost [ADR 0004](0004-any-input-read-at-each-tick.md) accepted, a mouse jiggler holding off every break, and no longer counts a single stray key._

Since ADR 0004 any input counted, so a keep-awake app's jiggler, which nudges the mouse once a minute, held off every break and kept the alert repeating at an empty desk, and a single stray key ended a break. Each tick on macOS now also runs `pmset -g assertions`. When WindowServer's "UserIsActive" assertion names the last input a `tickle.nxevent`, an event software posted, the tick saw no input, and neither does one under the lock screen, so the password alone never counts. Real input names its device (the keyboard, the trackpad, a mouse). Input counts once two ticks in a row saw it, so a stray key, seen by one tick, doesn't; on a first install, when the shared timer has no input yet, the first tick's counts at once. A tick saw input when the idle time is under 9 seconds, a second under the tick's 10, so a nudge or a key is new at one tick only. The `pmset` line is undocumented, like the lock's `IOConsoleLocked`; when it's missing or doesn't match, the two ticks in a row decide alone, and a nudge once a minute never fills two of them. Neither does a tick before a gap, such as a closed lid, with one after it. Off macOS no idle time is read, so nothing changes there.

## Considered Options

- **A longer run**, such as 3 ticks in a row, or a level from 0 to 3 that goes up and down with them: it reads the return later still, and 2 ticks already never pair a nudge once a minute.
- **Two ticks in a row alone**, without `pmset`: a stray key next to a nudge would make two, and end a break about 3 times in 10.
- **`pmset` alone**, any unposted input counting: a single stray key would still end a break.
- **The keyboard's own last-event time**: a posted nudge never touches it, but trackpad and mouse use wouldn't count.

The return from a break is read 10 to 20 seconds late, at the second tick, but counts from the input the first tick saw, so the break keeps its length. Input 20 seconds or more apart, as scrolling every 20 or 30 seconds while reading, doesn't hold off a break. Input that remote control posts, such as Screen Sharing's, never counts. Universal Control input from another Mac most likely shows as a device, not as posted (its binary injects events through a virtual HID service), but this wasn't observed.
