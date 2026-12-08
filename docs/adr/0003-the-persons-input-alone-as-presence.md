# The person's input alone as presence

_A subsequent change: the tally does not count pomodoros for a repository. It counts the pomodoros of the person from all repositories. Thus, the activity of the agent does not count at all, not as presence and not for the tally. Core continues to get the tool results of the main loop for the check-in, and its replies for the summary._

ADR 0002 counted the activity of the main loop (a prompt, its replies, its tool calls) as presence of the person. Thus, when the person monitored the agent, this was not a break. But then the plugin did not find a break that the person started while the agent ran. While the agent made tool calls, the 3 minutes away did not add up. If the person was back before 3 minutes without activity of the agent, the plugin counted no break at all.

The time while the agent runs is a good time for a break. Thus, after this decision, only the input of the person is presence, on all platforms: on macOS, the keyboard or mouse input that counts, and the prompts that the person sends. The replies and tool calls of the agent, and the prompts that the person did not type, do not prevent a break and do not stop a break. The activity of the main loop continues to select the repository that gets the pomodoro in the tally. If the system has no idle time to read (Linux, Windows, SSH), the plugin uses only the prompts as input, not the activity of the agent. This decision replaces the part of ADR 0002 about activity, and the remaining parts of ADR 0002 stay.

## Considered Options

- **Keep the agent's activity as presence, and lock the screen to step away**: at that time, a lock counted immediately. But if the person does not lock the screen for a break, the plugin does not find the break. The plugin is for persons who do not think of their breaks.
- **Let the agent's activity hold off a break for a while only**, for example for 10 minutes after the last input of the person: a threshold is necessary, and the plugin does not find a break that is shorter than this threshold.
- **The agent's activity as presence off macOS only**: on other systems, this activity was the only data that the plugin had. But then a break while the agent runs can count on one platform and not on a different platform.

After this decision, if the person monitors a long turn and does not touch the keyboard or the mouse for 3 minutes, this is a break. ADR 0002 rejected this result. This decision accepts it.
