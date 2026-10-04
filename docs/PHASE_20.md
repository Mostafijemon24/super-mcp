# Phase 20 — Master Agent and deterministic planner

Phase 20 adds a planning layer. The planner proposes a typed `ExecutionPlan`. It does not call providers, browsers, databases, shells, or external MCP tools.

Execution still goes through `ToolExecutor`, which keeps authorization, policy, approval, verification, and audit authoritative.

The installed planner is deterministic. It does not call a model. A future model may propose a plan, and that proposal is untrusted until `PlanValidator` accepts it.

See:

- `docs/MASTER_AGENT.md`
- `docs/CAPABILITY_GRAPH.md`
- `docs/PLANNER_ARCHITECTURE.md`
- `docs/PLAN_VALIDATION.md`
- `docs/PLAN_EXECUTION.md`
- `docs/PLAN_RECOVERY.md`
- `docs/PLAN_SECURITY.md`
- `docs/PLAN_APPROVAL.md`
- `docs/PLAN_VERIFICATION.md`
- `docs/PLAN_LIMITS.md`
