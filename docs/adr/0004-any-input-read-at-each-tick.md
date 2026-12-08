# Any input, read at each tick

_[ADR 0005](0005-input-counts-at-two-ticks-in-a-row.md) removes the bad result that this decision accepted: a jiggler that prevents all breaks. Also, with ADR 0005, one accidental key does not count._

_This decision replaces the part of [ADR 0002](0002-the-papers-rhythm-without-timing-settings.md) about looks at `ioreg` at intervals of 10 seconds._

Input counted only when 3 looks at `ioreg`, one at intervals of 10 seconds, saw it in one minute. This rule ignored an accidental key, and the nudge that the mouse jiggler of a keep-awake app gives each minute. The rule used a second timer for each session, a list of looks, a different time value for when the person is back, and a wake. The wake ticked at the accurate time when a break started, because the tick came one time each minute.

The decision: one tick at intervals of 10 seconds reads the idle time and the screen lock, and all input counts. There are no looks and no wake. A tick continues to see a break that is only some seconds longer than 3 minutes.

## Considered Options

- **Keep the 3-looks rule**: with this rule, a Mac with a jiggler can see a break, but the rule is the most difficult part of the rhythm. Lorenzo made the decision to remove it.
- **Read the idle time once a minute, with no wake**: this alternative has the smallest quantity of code. But possibly a tick does not see a break of 3 to 4 minutes, because the break falls between two ticks.
- **Read it once a minute and keep the wake**: this is correct, but it keeps `Host.after` and a second type of tick.

After this decision, a jiggler prevents all breaks. Thus, a person who runs a jiggler must lock the screen to start a break. This decision accepts this result. A tick at intervals of 10 seconds also loads and saves the shared timer 6 times more frequently. For the sessions of one person, this is not a problem.
