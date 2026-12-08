# The paper's rhythm, without timing settings

_[ADR 0003](0003-the-persons-input-alone-as-presence.md) replaces the part about the activity of the main loop as presence. [ADR 0004](0004-any-input-read-at-each-tick.md) replaces the part about looks at `ioreg` at intervals of 10 seconds._

The plugin had a different rhythm: a pomodoro and a break with the lengths that the person set (`workMinutes`, `breakMinutes`), with no sets and no long break. Some times each day, this rhythm caused problems: a chime in a meeting, or a key that canceled a break.

The decision: the plugin follows the paper of Cirillo (_The Pomodoro Technique_, v1.3, 2007). It accepts the ranges that the paper gives, and it does not tell the person to set numbers. A pomodoro is 25 minutes. 3 minutes or more away from the computer is a short break, and 15 minutes or more is a long break. After a set of four, the alert tells the person to start a break of 15 to 30 minutes. The plugin removes `workMinutes`, `breakMinutes`, `moveSeconds` and `checkIn`, and it ignores their values. `sound` and `emoji` stay.

The check-in is always on, because without it the plugin is not necessary. The person tells the plugin about a meeting with `/pomodoro quiet`. The plugin does not find a meeting through the microphone, the camera or the calendar.

The activity of the main loop (a prompt, its replies, its tool calls) shows that the person is there. Thus, when the person monitors the agent, this is not a break. This activity prevents a break, but it does not stop a break. But a prompt that the person types is input of the person, and it stops a break. The work of a subagent does not count. The length of a break starts at the last input of the person, not at the last activity of the agent. If the system has no idle time to read (Linux, Windows, SSH), the plugin uses the activity of the agent as input: this activity also stops a break, and the break starts from it.

The plugin does not use `osascript` after this decision. The input idle time and the screen lock come from `ioreg`, at intervals of 10 seconds and of one minute. There is no fallback banner. Thus, if the agent cannot show a banner (Pi, Apple Terminal), the alert is the alert of the agent and the chime.

## Considered Options

- **Keep the timing settings**, and add sets and a long break: the person has more to set. Also, a length that the person selects one time does not agree with the breaks that they start. The ranges of the paper accept all of these breaks.
- **Learn the lengths from use**: the plugin can then move to the stretches of 90 minutes that it must stop.
- **Detect meetings** from the microphone or camera in use, or from the calendar: the plugin then listens to the person, and Lorenzo rejected this. The person tells the plugin about quiet, and quiet stops automatically with a lock or a closed lid of 3 minutes or more.
- **The person's input alone as presence**: when the person monitors a long turn, the pomodoro can stop. **A subagent's work too**: its long runs can prevent all breaks. **A break from the agent's last activity**: for a person who left before the end of a long turn, the plugin can count a shorter break than the break that the person started, possibly a short break for a long break.
- **Keep osascript**, a watcher that read the mouse four times each second, and a banner that macOS showed as from Script Editor: this is a process that runs for a long time for each session. A look at `ioreg` at intervals of 10 seconds gives the same information, because an accidental nudge does not count at all with the new rules.
