# Any input, read at each tick

_[ADR 0005](0005-input-software-posted-is-no-presence.md) removes its cost, a jiggler holding off every break, and no longer counts a single stray key._

_This reverses the part of [ADR 0002](0002-the-papers-rhythm-without-timing-settings.md) on looks at `ioreg` every 10 seconds._

Input counted only once 3 looks at `ioreg`, one every 10 seconds, saw it within a minute. That filtered out a stray key and the nudge a keep-awake app's mouse jiggler gives every minute. It took a second timer per session, a list of looks, a separate return time, and a wake that ticked at the exact moment a break began, since the tick came once a minute. Now one tick every 10 seconds reads the idle time and the screen lock, and any input counts. There are no looks and no wake. A break of just over 3 minutes still lands on a tick.

## Considered Options

- **Keep the 3-looks rule**: it is what lets a Mac with a jiggler see a break, but it is the most complex part of the rhythm. Lorenzo chose to drop it.
- **Read the idle time once a minute, with no wake**: the least code, but a break of 3 to 4 minutes could fall between two ticks and go unseen.
- **Read it once a minute and keep the wake**: correct, but it keeps `Host.after` and a second kind of tick.

A jiggler now holds off every break, so a person who runs one locks the screen to take a break; that's the cost. A tick every 10 seconds also loads and saves the shared timer 6 times as often, which is cheap for one person's sessions.
