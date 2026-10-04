# Master agent

The master agent is a planner and coordinator. It is not an authorization, policy, credential, or approval authority.

It can:

- normalize an objective
- search the capability graph
- propose a plan
- explain the plan in a short summary
- ask `PlanExecutor` to run an already valid plan

It cannot:

- call a provider
- open a browser
- send HTTP
- run SQL or a shell
- read the filesystem
- call an external MCP tool directly
- invent a tool, connection, or target

`planner.plan` does not execute. `planner.execute` loads the stored plan and calls `ToolExecutor` once per ready step.
