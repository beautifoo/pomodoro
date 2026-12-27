# Pomodoro

A tool in coding agents that tells the person to start breaks. At the end of a pomodoro, it gives an alert to the person and a check-in to the agent. The agent can then give a summary of the session, if this helps.

## Language

### Time

**Pomodoro**:
25 minutes at the computer, the unit of the Pomodoro Technique. A pomodoro is completed, and it counts, when its 25 minutes are over and the person is at the computer. For this, the last input is not more than 2 minutes before (or quiet is on), and the screen is not locked. If a break stops the pomodoro before that, it does not count. The next pomodoro starts only after a break. Until a break occurs, the pomodoro stays at its end.
_Avoid_: block, work block, work period

**Set**:
Four pomodoros. The first pomodoro of a set starts after a long break. At the end of the fourth pomodoro, it is time for a long break.

**Break**:
3 minutes or more away from the computer: with no input (also when the agent runs), with the screen locked, or in a gap. The length of a break starts at the last input of the person. The next pomodoro starts when the person is back.

**Short break**:
A break of 3 up to 15 minutes: the 3 to 5 minutes of the paper, and longer. The set continues.

**Long break**:
A break of 15 minutes or more: the 15 to 30 minutes of the paper, and longer. A long break starts a new set.

**Late break**:
A break that comes 5 minutes or more after the end of the pomodoro, when its stretch is 30 minutes or longer. `/pomodoro today` counts the stretch in progress as a late break when the stretch is that long.

**Gap**:
3 minutes or more when no session of the agent ticks, for example with a closed lid or with no open session.

**Tick**:
One check of the clock, the input idle time and the screen lock, at intervals of 10 seconds.

**Input**:
Keyboard or mouse input that the idle time of macOS shows at two ticks in a row, or a prompt that the person sends. One accidental key, which only one tick sees, is not input. The jiggler of a keep-awake app moves the mouse one time each minute, and it also does not show at two ticks in a row. Input while the lock screen shows does not count until a tick sees that the screen is unlocked.

**Activity**:
A prompt, a reply, or a tool call of the main loop, when it starts and when it stops. Only a prompt that the person sends shows that the person is there, as input. The remaining activity does not prevent a break and does not stop a break. Thus, the person can start a break while the agent runs. If the person monitors the agent for 3 minutes with no input, this is also a break. If the system has no idle time to read (Linux, Windows, SSH), the prompts of the person are the only input.

**Quiet**:
The condition that `/pomodoro quiet` sets on, for a meeting or a demo. The count continues, but no alert, warning or note tells the person to start a break. If the person stays at the computer with no input, this is not a break. A lock or a gap that is sufficiently long for a break stops quiet. When you run the command again, it also stops quiet. If not, quiet stops automatically one set after it started: 4 **Pomodoros** and the 3 short **Breaks** between them, 109 minutes.
_Avoid_: mute, meeting mode, do not disturb

**Shared timer**:
The data that all sessions of one agent share: the start of the stretch since the last break, if the pomodoro of this stretch counts, the pomodoros of the set before this stretch, the last tick, the last alert, the last input of the person, the break in progress, and if quiet is on.

### Agents

**Agent**:
Claude Code or Pi, the coding agent that the person uses.
_Avoid_: host, app

**Session**:
One open session of an agent. Only a session in a terminal counts.

**Main loop**:
The turn of the agent, not the run of a subagent.

### What the person and the agent get

**Count**:
The pomodoro in progress in the set, and its minutes: `🍅 3 of 4 · 12/25m`. At the end of the pomodoro, the count stays at `25/25m` until a break. After the fourth pomodoro, the count continues above 4 (`5 of 4`, `6 of 4`…) until a long break. When it is time for a break, a warning adjacent to the count shows the minutes since the last break: `🍅 52m, time for a break`.

**Alert**:
The alert of the agent and a chime, at the end of a pomodoro. The alert of the agent is a toast in Claude Code, and also a banner if the terminal can show one. In Pi, it is a warning line. The alert tells the person to start a short break, or a long break at the end of a set.

**Check-in**:
A note on a tool result of the main loop at the end of a pomodoro. It tells the agent to continue, to give a summary if this helps, and to tell the person to start a break (a long break at the end of a set). It is always on.
_Avoid_: reminder, rabbit-hole check

**Summary**:
The paragraph that starts with "Pomodoro:", which the agent can write after a check-in. The plugin logs the first summary.

**Log**:
The summaries of today and yesterday, with their time. `/pomodoro today` shows the summaries of today.

**Tally**:
The pomodoros and breaks of the person, of today and yesterday, from all repositories. `/pomodoro today` counts the pomodoros and breaks of today, with the late breaks and the longest stretch.

## Relationships

- An **Agent** keeps one **Shared timer**, which all its **Sessions** read and write. Claude Code and Pi keep one each.
- A **Break** stops the **Pomodoro** in progress, and the next **Pomodoro** starts after the **Break**. Without a **Break**, the next **Pomodoro** does not start.
- A **Short break** keeps the **Set**, and a **Long break** starts a new **Set**. After the end of the fourth **Pomodoro** of a **Set**, the **Alert**, the warning and the **Check-in** tell the person to start a **Long break**, until a **Long break** occurs.
- The first **Alert** comes at the end of a **Pomodoro**, and a **Pomodoro** that has an **Alert** counts, also if the person makes no more **Input**. Then an **Alert** comes at intervals of 5 minutes until a **Break**: one time for each **Agent**, and not at all while **Quiet** is on.
- Each **Session** gets a maximum of one **Check-in** for each **Pomodoro**: on the first tool result of its **Main loop** after the end of the **Pomodoro** and before a **Break**. A **Session** gets no **Check-in** while **Quiet** is on.
- A **Check-in** gets a maximum of one **Summary**, which goes into the **Log**.

## Example dialogue

> **Dev:** "The person was at the computer for 52 minutes after a **Long break**, with no break, with one open session, and with the agent in operation all the time. How many **Check-ins** did the agent get?"
> **Domain expert:** "One, immediately after 25 minutes, on the next tool result of the **Main loop**. Without a **Break**, no second **Pomodoro** starts, thus no **Check-in** comes at 50 minutes. If the agent was idle from 20 to 52 minutes while the person did work, the agent also gets one **Check-in**: on its first tool result after that time. The **Count** shows `1 of 4 · 25/25m`: the first **Pomodoro** of the **Set**, at its end, and it stays there. The warning shows `52m`, because it counts from the last **Break**. If the person starts a **Break** at this time, it is a **Late break**."
> **Dev:** "And if the person closed the lid for ten minutes in this period?"
> **Domain expert:** "This **Gap** is a **Short break**. If the **Gap** stopped a **Pomodoro** before its end, this **Pomodoro** does not count. The next **Pomodoro** starts when the person is back, and the **Set** continues."

## Flagged ambiguities

- "Pomodoro" is the name of the software and of its unit, as in the technique ("the Pomodoro Technique", "a Pomodoro"). The decision: "Pomodoro" with no article is the software (the Claude Code plugin and the Pi extension), and "a pomodoro" is the unit. The word in the count without the emoji ("pomodoro 3 of 4 · 12/25m", "pomodoro on a break") is the name of the software.
- "block", "work block" and "work period" were other words for a **Pomodoro**. The decision: use **Pomodoro**, the word of the technique. The code keeps `blockStart` (in the shared timer) for the start of the stretch since the last break.
- Here, a **Pomodoro** follows the lengths of the paper (Cirillo, _The Pomodoro Technique_, v1.3, 2007): 25 minutes, a **Short break** from 3 minutes, and a **Long break** from 15 minutes after a **Set** of four. A **Pomodoro** that stops before its end does not count. The differences from the paper: a **Pomodoro** starts automatically with the first input after a break, not for a task. Also, the plugin finds a break, and the person does not start a break when the timer gives a signal. Thus, the **Pomodoro** stays at its end until a break occurs, and the **Alert** is for this condition.
- The last **Input** can come up to 2 minutes before the end of a **Pomodoro**. The plugin sees no difference between a person who reads and a person who left. The decision: the **Pomodoro** counts, because its **Alert** comes ([ADR 0006](docs/adr/0006-the-alert-completes-a-pomodoro.md)).
