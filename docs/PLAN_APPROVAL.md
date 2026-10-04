# Plan approval

Approval is the existing Super MCP grant. The planner does not approve itself.

A plan that contains a mutation or high-risk step is stored as `APPROVAL_REQUIRED`. `planner.execute` throws `APPROVAL_REQUIRED` and makes no tool call until the grant matches:

- organization
- actor
- plan id
- plan hash
- step ids
- capability ids
- targets
- risk
- estimated cost
- policy version

Changing a target recomputes the hash. The previous grant is `CONFLICT`.

`planner.execute` does not replace a deployment, ads, WordPress, or media approval. The underlying tool still passes through `ToolExecutor`. When the plan grant matches, the executor receives `approved: true` for that call only.

The planner cannot extend an approval TTL.
