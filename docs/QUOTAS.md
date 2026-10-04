# Quotas

Organization quotas, capped by system config:

- queued executions
- concurrent executions
- planner, MCP, media, and deployment classes
- storage units

A decision is allow, or `QUOTA_EXCEEDED`. An organization value above the system maximum does not raise the ceiling. A lower organization value tightens it.

The check runs at submit and again before the provider call. Changing plan id, tool id, or calling through `mcp` or `browser` still counts against the organization. Queue depth at the backlog threshold emits `queue_backlog` and further submits fail when `maxQueued` is reached.
