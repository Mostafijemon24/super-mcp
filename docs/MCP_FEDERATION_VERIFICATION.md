# Federation verification

Read-only external results use verification state `NOT_REQUIRED`. The response is still schema-bounded and marked unverified in the sense that Super MCP does not treat the provider text as policy. `verified` is `false`.

Mutation results use `UNAVAILABLE`. A `success` field from the external server is not accepted as verification. This phase does not perform a generic read-after-write, because the external server's own read tool is not an independent source of truth unless a later phase maps it explicitly.

There is no automatic rollback.

If the payload includes a short `structuredContent.taskId`, Super MCP stores a new unguessable task id scoped to the organization. `mcp.federation.task.get` returns `NOT_FOUND` for every other organization and does not list tasks. Creating a task does not mark it completed. The stored state is `UNKNOWN`.
