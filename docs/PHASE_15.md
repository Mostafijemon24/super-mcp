# Phase 15 — Deployment health, controlled rollback, and recovery

## Status

Implemented on top of Phase 14 (`a92984e`). Migration `0005_deployment_health.sql` extends the deployment rows with health, verified-good timestamps, operation, and provenance. It does not replace the Phase 14 tables.

## Decisions

Recorded in [`DEPLOYMENT_HEALTH.md`](./DEPLOYMENT_HEALTH.md), [`DEPLOYMENT_ROLLBACK.md`](./DEPLOYMENT_ROLLBACK.md), [`DEPLOYMENT_RECOVERY.md`](./DEPLOYMENT_RECOVERY.md), and [`AWS_ECS_ROLLBACK.md`](./AWS_ECS_ROLLBACK.md):

1. A rollback target is a verified-good deployment row, not a caller-supplied task definition and not merely the previous ECS revision.
2. Super MCP does not roll back automatically. ECS circuit-breaker rollback is observed and labeled `AWS_MANAGED`.
3. `ROLLED_BACK` and `AWS_MANAGED_ROLLED_BACK` are different outcomes.
4. The failed deployment row stays failed. Recovery is a new row.
5. Service-deployment statuses such as `ROLLBACK_IN_PROGRESS` are stored as returned. They are not collapsed into `FAILED`.

## Runtime

Without GitHub App credentials the gateway logs `LIVE GITHUB CREDENTIALS NOT CONFIGURED`. Without platform AWS keys it logs `LIVE AWS CREDENTIALS NOT CONFIGURED`. No rollback is simulated.

## Non-goals

Browser automation, Cloudflare rollback, Kubernetes, blue/green, canary, traffic shifting, image rebuild, and a second AWS mutation. EventBridge delivery is not required for this phase.
