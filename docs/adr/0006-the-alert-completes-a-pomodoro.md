# The alert completes a pomodoro

Two rules told when a pomodoro was completed. The alert, the warning and the check-in used the clock: they came at minute 25. The set and the tally used the last input: it had to come at minute 25 or later. Thus, an alert could come for a pomodoro that did not count. This occurred in real use, with the last input 1.9 minutes before the alert.

The plugin sees no difference between two persons. One person reads from minute 23:30, hears the chime and stands up. The other person leaves at minute 23:30, and the chime comes at an empty desk. Thus, the two pomodoros must have the same result.

The decision: the two pomodoros count, and there is one rule. A pomodoro is completed when its 25 minutes are over and the person is at the computer. The person is at the computer if there was input in the last 2 minutes and the screen is not locked, as for the alert. The set, the tally, the alert, the warning and the check-in all use this rule. While quiet is on, no input is necessary, and the pomodoro counts with no alert.

## Considered Options

- **The last input decides**, and the alert waits for input at minute 25 or later: this was the smallest change, and no pomodoro counts with less than 25 minutes. But for a person who only reads, the alert comes up to 3 minutes late, or it does not come. If the person reads from minute 23:30 to minute 28, the first alert comes at minute 53.
- **Keep the two rules**: a person who stands up immediately at the chime loses the pomodoro. Then `/pomodoro today` can show no pomodoro, with the summary of that pomodoro below it.

A person who leaves in the last 2 minutes gets a pomodoro with 23 to 25 minutes. A stretch stops at the last input. Thus, on a day with a pomodoro, `/pomodoro today` shows 25 minutes or more for the longest stretch.
