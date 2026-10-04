# Planner architecture

```
objective → intent → capability graph → candidate plan → validator → policy → approval → PlanExecutor → ToolExecutor → verification → audit
```

The agent is not the executor. The planner is not the policy engine. A plan is not an approval. A provider is not authorization.

Plans are JSON. They contain no functions, callbacks, shell commands, or template evaluation. Output references use `{ $ref: { fromStep, path } }`.

The same intent, graph, policy, and actor produce the same candidate. Selection does not use randomness.

Explanations are one sentence per step. Hidden chain-of-thought is not stored. The objective is stored as a 160-character summary and a SHA-256 hash.

Tools:

- `planner.plan` 1.0.0
- `planner.explain` 1.0.0
- `planner.execute` 1.0.0
- `planner.status` 1.0.0
- `planner.cancel` 1.0.0
- `planner.replan` 1.0.0

There is no `planner.raw`.

Permissions are `planner.read`, `planner.plan`, `planner.execute`, `planner.cancel`, and `planner.replan`. `planner.execute` does not grant the underlying tool permission.
