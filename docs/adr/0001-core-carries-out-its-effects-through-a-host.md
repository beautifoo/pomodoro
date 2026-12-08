# Core carries out its own effects through a host

Core was a pure `step()` that returned effects as data. Each agent did these effects with its APIs, and core did not see the API of an agent: there was no host and no adapter. Thus, the two agents had the same code for the tick, the shared timer, the idle time, the watcher and the log, and the two copies became different. Only Pi canceled the pending wake. Thus, with breaks of 1 minute, the ticks of Claude Code increased by one each minute. Also, only Pi joined a line of watcher output that came in two pieces.

The decision: core exports `createInstance(host, options)`, one instance for each session. Each agent gives it a host of general functions (the clock, the store, command runs, its repository, how it shows the count, the alert of the agent, a plain toast, a value that a reload keeps). The agent also passes its events to the instance. The rules of the rhythm stay pure functions in core. As before, core does not see the API of an agent. A function that only one agent has stays in the code of that agent.

## Considered Options

- **Effects as data only**, as before: each rule about how to do an effect was in the two agents, and the two copies were different before this decision.
- **A host of specific actions** (read the idle time, play the chime): the macOS commands are the same for the two agents. Thus, they must be in core, not in each host.
