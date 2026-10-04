# Plan validation

`PlanValidator` checks a proposal before it is stored and again before execution.

A plan is rejected when it has:

- an unknown or blocked capability
- a dependency cycle (`PLAN_CYCLE_DETECTED`)
- a missing dependency
- an unsafe key (`__proto__`, `constructor`, `prototype`)
- a template such as `{{eval}}`
- an endpoint, command, organization, actor, or policy override
- more steps or tool calls than the configured budget (`PLAN_TOO_COMPLEX` or blocked)

Ambiguous targets, missing deployment bindings, and missing commit SHAs return `REQUIRES_INPUT` with the field name. The planner does not pick the first or most recent match.

The plan hash is SHA-256 of the canonical capability ids, versions, schema hashes, inputs, dependencies, targets, risk, cost, and policy version.
