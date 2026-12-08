# Input software posted is no presence

_This removes the cost [ADR 0004](0004-any-input-read-at-each-tick.md) accepted: a mouse jiggler holding off every break._

Since ADR 0004 any input counted, so a keep-awake app's jiggler, which nudges the mouse once a minute, held off every break and kept the alert repeating at an empty desk. Each tick on macOS now also runs `pmset -g assertions` and skips its reading when WindowServer's "UserIsActive" assertion names the last input a `tickle.nxevent`: an event software posted. Real input names its device (the keyboard, the trackpad, a mouse). The line is undocumented, like the lock's `IOConsoleLocked`; when it's missing or doesn't match, the reading counts as before. Off macOS no idle time is read, so nothing changes there.

## Considered Options

- **A filter on the idle time**, such as input counting only after 3 ticks in a row, or a level that goes up and down with them: it needs a threshold, and Lorenzo preferred none. Each one also turns light use, or a stray key next to a nudge, into a false break or a false return.
- **The keyboard's own last-event time**: a posted nudge never touches it, but trackpad and mouse use wouldn't count.
- **Warn that a jiggler runs**: breaks would still need the lock.

A single stray key still ends a break, as under ADR 0004. Universal Control input from another Mac most likely shows as a device, not as posted (its binary injects events through a virtual HID service), but this wasn't observed.
