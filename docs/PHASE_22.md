# Phase 22 — Enterprise production hardening

Phase 22 hardens the control plane that Phases 15–21 already built. It does not add a planner, a provider vertical, or a second agent.

## Queue decision

Postgres is already the durable store. There was no shared job queue. Deployment locks and media jobs stay in their own tables. Phase 22 adds a Postgres queue on `control_executions` using `FOR UPDATE SKIP LOCKED`, leases, and fencing tokens. Redis, Kafka, and SQS are not introduced.

## What is authoritative

Plans, approvals, executions, locks, recovery, and tenant ownership live in Postgres (or the in-memory store that implements the same rules in tests). Process memory is a cache. A new `ControlPlane` bound to the same store resumes queued work.

## Execution path

`submit` returns `QUEUED` and an execution id. A worker claims with a lease and a monotonic fencing token, revalidates authorization, policy, approval, plan hash, capability hash, target binding, and connection, then calls the effect. Completion requires verification. Unknown mutations are not retried.

## Measured locally

- Logical restore of one tenant snapshot: `logicalRtoMs=0` in the fixture test. The test fails if that restore takes 2 seconds or longer. This is not a production database restore time.
- Recovery point: the logical snapshot itself. Production RPO is the age of the latest verified snapshot. Continuous WAL archiving is not implemented.
- In-process load: 30 jobs, 4 workers, `elapsedMs=1`, 30 completions, 30 effect calls. This is not an enterprise-scale claim.
- `EXPLAIN` of the claim statement used `Index Scan` on `control_executions_state_idx` for the tested organization filter.

## Explicitly unchanged

Phase 20 plan and step transitions stay in the planner. A completed plan returns its view instead of moving backward. Deployment rollback stays the Phase 15 verified-good path. Media jobs stay idempotent and cost-guarded. Browser sessions stay ephemeral. Organization Snapshot stays separate from website backup.

The gateway inbound MCP server stays on `@modelcontextprotocol/sdk` 1.32.0. The federation client is SDK 2.3.0. Moving the inbound server to SDK v2 requires Zod 4 and a different registration API, which would rewrite the working gateway. That compatibility boundary stays in place.

`PgControlStore` is the authoritative queue. `MemoryControlStore` is the same claim and fencing rules for unit tests. Migration `0011_control_resources.sql` stores resource identity on the execution row. Tenant transactions set `lock_timeout` to 5 seconds. Cumulative estimated cost is capped by `maxEstimatedCostMinor` and is not treated as actual cost.

## Not claimed

This phase does not certify SOC 2, ISO 27001, or HIPAA. It does not implement billing, a marketplace, or automatic production rollback.
