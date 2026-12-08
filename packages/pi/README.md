# Pomodoro for Pi

After 25 minutes without a break, you get an alert that tells you to start a break. Your agent gets a note, and it can give a summary of the session if this helps.

```
pi install npm:@beautifoo/pi-pomodoro
```

It runs only in the terminal UI of Pi, not with `-p`, `--mode json` or RPC. The footer counts your pomodoros in sets of four, and your minutes. The next pomodoro starts only after a break. On macOS, a break is 3 minutes with no keyboard or mouse input (the idle time), also while the agent runs. On other systems, a break is 3 minutes with no prompt from you in all Pi sessions. A long break is 15 minutes or more, and after the fourth pomodoro the alert tells you to start one. `/pomodoro today` counts the pomodoros of today and shows the check-ins. `/pomodoro quiet` stops the alerts during a meeting.

Put the settings in `~/.pi/agent/pomodoro-settings.json`. The extension reads this file when a session starts, or on `/reload`. These are the defaults:

```json
{
	"sound": true,
	"emoji": true
}
```

If the file does not have a key, or the key is empty, the key keeps its default. If a value is not `true` or `false`, the timer stays off. The timer also stays off if the JSON in the file is not correct, or if the extension cannot read the file. An error tells you the cause.

The [repository](https://github.com/beautifoo/pomodoro) has the details, and the same plugin for Claude Code. The license is MIT. Pomodoro Technique® is a registered trademark of Francesco Cirillo; this package isn't affiliated with it.
