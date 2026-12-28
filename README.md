# Pomodoro for Claude Code and Pi

After 25 minutes without a break, you get an alert that tells you to start a break. Your agent gets a note, and it can give a summary of the session if this helps. Pomodoro is a plugin for [Claude Code](https://code.claude.com) and an extension for [Pi](https://pi.dev).

## Install

### Claude Code

Run this at the prompt of a Claude Code session in a terminal:

```
/plugin install pomodoro --marketplace beautifoo/pomodoro
```

Type `y` to add the marketplace. Then push Enter to install the plugin for your user (or select a different scope).

Or run this in a shell:

```
claude plugin install pomodoro --marketplace beautifoo/pomodoro
```

For the plugin, Claude Code 2.1.304 or a subsequent version is necessary. Also, `npm` must be on your PATH: [Node.js](https://nodejs.org) installs it, and Claude Code fetches the plugin from npm with it. Without `npm`, the install fails with "Could not resolve @beautifoo/claude-pomodoro@latest from the npm registry: npm exited with an error". The plugin runs only in terminal sessions: not in the desktop app, VS Code or `claude -p`. It uses the plugin API of Claude Code for TypeScript hooks, which is in early access. Thus, an update of Claude Code can break the plugin.

Claude Code does not automatically update plugins from a marketplace such as this one, unless you set auto-update on for the marketplace in `/plugin` → Marketplaces. To update the plugin manually, run these commands. Then run `/reload-plugins` in the open sessions:

```
claude plugin marketplace update pomodoro
claude plugin update pomodoro@pomodoro
```

To remove the plugin, run this:

```
claude plugin uninstall pomodoro@pomodoro
```

### Pi

```
pi install npm:@beautifoo/pi-pomodoro
```

Tests show that the extension operates correctly with Pi 1.5. It runs only in the terminal UI of Pi: not with `-p`, `--mode json` or RPC. `pi update --extensions` updates it, and `pi remove npm:@beautifoo/pi-pomodoro` removes it.

## Features

The features are the same in the two agents. This list shows them as Claude Code shows them, and the differences in Pi come after the list.
- **Check-in.** At the end of the pomodoro, Claude gets a note with its next tool result. The note tells Claude that you had no break for 25 minutes, and that it must continue the task. It also tells Claude to give a short summary of the session in its next reply, if this helps you. The summary tells if the session continues to agree with the initial goal, in a paragraph that starts with "Pomodoro:". Then the note tells Claude to tell you to start a break, or a break of 15 to 30 minutes after the fourth pomodoro of a set. The note does not stop Claude, and it does not wait for you: Claude makes the decision about the summary.

  A line in the transcript tells you that the plugin sent the note. Each open session gets it one time for each pomodoro, thus one time until you start a break. It sends the note only during a turn of Claude: the note does not wait in an idle session for your next prompt. The note goes only to the main loop. Thus, during a subagent that runs for a long time, the note comes when the subagent returns.
- **Log.** The summary of Claude at each check-in is the first "Pomodoro:" paragraph in a reply after the check-in. The plugin keeps the summaries of today and yesterday, with their time, in the plugin store of Claude Code on this computer (`~/.claude/plugins/store/`). It also keeps a tally of your pomodoros and breaks there. It removes older entries when it writes a new one. `/pomodoro today` counts the pomodoros of today and shows the summaries of today, from all repositories. A break that comes 5 minutes or more after the end of the pomodoro counts as a late break.
- **Count.** It shows the pomodoro in progress in a set of four, and its minutes. The count is at the right of the prompt footer, adjacent to the other labels: `🍅 3 of 4 · 12/25m`. The next pomodoro starts only after a break, thus the count stays at `25/25m` until you start a break. When it is time for a break, a status line below the prompt also tells you this, with the minutes since your last break. Claude Code shows the status line of a plugin in yellow with a ⚠, as in `⚠ pomodoro: 🍅 27m, time for a break`. A phone that follows the session shows only that line.
- **Alert.** After a pomodoro of 25 minutes, the plugin plays a chime and shows a toast and a desktop notification. The alert comes again at intervals of 5 minutes until you start a break. But it does not come after you are away for 2 minutes (possibly, the break is in progress), or while the screen is locked.

The plugin runs on a clock, with a tick at intervals of 10 seconds. Thus, the alert comes at the correct time, also when you do not type to Claude. It uses English, Italian, German, French, Spanish, Portuguese, Russian or Chinese. It selects the language from the `language` setting of Claude Code, or if there is no setting, from the language of your Mac. For a different language, it uses English.

In Pi, the count and the break warning use one entry at the bottom of the screen. The alert is a warning line in Pi, with the chime. The log is in `~/.pi/agent/pomodoro-log.json`, and the tally is in `~/.pi/agent/pomodoro-tally.json`. The language is the language of the Mac.

## Breaks

You do not start or stop the timer:
- 3 minutes with no keyboard or mouse input (macOS idle time) counts as a break. 15 minutes or more counts as a long break, which starts a new set. The next pomodoro starts when you are back.
- Input counts when two checks of the idle time in a row, 10 seconds apart, see it. Thus, one accidental key or click does not stop a break. A prompt that you send counts immediately. The mouse jiggler of a keep-awake app moves the mouse one time each minute. Two checks in a row do not see this movement, thus it also does not count. If you read and scroll only at intervals of 20 seconds or more, this counts as a break after 3 minutes.
- The work of Claude (its replies and its tool calls) does not show that you are there. Thus, you can start a break while Claude runs. If you monitor Claude for 3 minutes and do not touch the keyboard or the mouse, this is also a break. The length of a break starts at your last input.
- When you lock the screen, the time away starts immediately, and the alerts stop. 3 minutes with the screen locked is a break. Input while the lock screen shows does not stop the break. When you use the Mac after you unlock it, the break stops.
- The idle time is the idle time of this Mac. Thus, 3 minutes on a different computer count as a break, unless you use the keyboard or trackpad of this Mac in that time (also through Universal Control).
- A closed lid, or a stretch with no open session of the agent, also counts as a break if it is 3 minutes or more.
- `/pomodoro quiet` is for a meeting or a demo. The count continues with no alert, chime, warning or check-in. If you stay at the computer with no input, this is not a break. Quiet stops when you run the command again, or when you lock the screen or close the lid for 3 minutes. It also stops automatically after 109 minutes: a set of 4 pomodoros and the short breaks between them. Thus, if you do not stop quiet after a meeting, it does not stay on.
- There is one timer for each person, and all your open sessions share it. Thus, three sessions do not give three notifications.
- Claude Code and Pi keep one timer each. When the two agents are open, each agent counts and gives alerts with its timer.

On Linux, on Windows, or through SSH, there is no system idle time to read. Thus, only your prompts count. If you send no prompt in a session of that agent for 3 minutes, this counts as a break, also while the agent runs.

## Settings

In `/config`, or in `pluginConfigs` in `settings.json`:

| Setting | Default | What it does                                                                                         |
| ------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `sound` | `true`  | If each alert plays a chime (macOS)                                                                  |
| `emoji` | `true`  | If 🍅 shows in the count and the alerts. When it is off, the footer shows `pomodoro 3 of 4 · 12/25m` |

If a value in `settings.json` is not `true` or `false`, the plugin does not load, and the screen does not tell you. Claude Code gives the name of the setting only in its debug log (`claude --debug`).

In Pi, put the same keys in `~/.pi/agent/pomodoro-settings.json`, which the extension reads when a session starts or on `/reload`. If the file does not have a key, or the key is empty, the key keeps its default. If a value is not `true` or `false`, the timer stays off. The timer also stays off if the JSON in the file is not correct, or if the extension cannot read the file. An error tells you the cause. An example of the file:

```json
{ "sound": false }
```

## Alerts

- **Banner.** It goes through the notification channel of Claude Code (`preferredNotifChannel`). Thus, your terminal shows it. When the Claude tab is active, Ghostty shows it for only some seconds, then removes it. Thus, possibly you do not see it. If the terminal cannot show a banner, there is no banner. This occurs in Apple Terminal, which has no notification channel, or if you set the notifications of Claude Code off.
- **Chime.** It is only audio, not a notification. Thus, you hear it also when possibly you do not see the banner, and when a Focus (Work, Do Not Disturb) is on.

A Focus stops the banner, unless the Focus lets your terminal show notifications: System Settings → Focus → (your Focus) → Allowed Notifications → Apps.

Pi has no notification channel. Thus, there is no banner in Pi.

## Development

The Claude Code plugin is in `packages/claude`, and the Pi extension is in `packages/pi`. The rhythm, with no API of the two agents in it, is in `lib/core`, which the build copies into each agent. Each agent makes an instance of core for each session, with a host that does the I/O of the agent ([ADR 1](docs/adr/0001-core-carries-out-its-effects-through-a-host.md)). [`GLOSSARY.md`](GLOSSARY.md) has the words that the project uses. In a clone of this repository, run:

```
bun install
bun run build
claude plugin validate packages/claude
bun run test
claude --plugin-dir packages/claude
```

`bun run build` copies `index.ts` (as `core.ts`), `messages.ts` and `timer.ts` from `lib/core/` to `packages/claude/hooks/` and `packages/pi/` (git ignores the copies). The cause: a Claude Code plugin can import only the files in the plugin. Run the build again after you edit core. `bun run test` runs the tests of core, of the plugin and of the extension, and a smoke test. The smoke test packs the extension as npm publishes it, and runs `/pomodoro` in Pi with that package.

The last command starts a session that loads the mod from the folder, and when you save a file, the session reloads it. Each load also writes the types of the `claude-code` module for your Claude Code version into `packages/claude/.claude-plugin/types/` (git ignores it). `packages/claude/tsconfig.json` points your editor and `tsc -p packages/claude` to these types. Thus, run the last command one time after you clone the repository.

For Pi, `pi -e ./packages/pi` starts a session that loads the extension from the folder. First, remove the installed package, or the two copies run.

The format and lint checks use [Biome](https://biomejs.dev) with the [`@lrnz09/biome-config`](https://www.npmjs.com/package/@lrnz09/biome-config) preset:

```
bun run check
bun run fix
bun run typecheck
```

To release, give the change in a changeset with `bunx changeset`. Then run `bun run bump`. It bumps the version of each package in the changesets, writes their changelogs, and copies the version of the plugin into `plugin.json`. The project does not publish core as a different package: core is a part of the plugin and of the Pi extension. Thus, a change to core must have a changeset for the two packages. When you push the release to `main` and the checks pass, CI publishes each new version to npm.

## License

[MIT](LICENSE)

Pomodoro Technique® is a registered trademark of Francesco Cirillo; this project isn't affiliated with it.
