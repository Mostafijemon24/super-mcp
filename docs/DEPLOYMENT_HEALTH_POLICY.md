# Deployment health policy

Health and rollback planning use `deployment.plan`. They do not mutate ECS.

`deployment.rollback.execute` is `HIGH` and `requiresApproval` for staging and production. The executor rejects a missing approval with `APPROVAL_REQUIRED` before the handler runs. The handler then compares the approval with the live service and the verified-good row. A mismatch is `CONFLICT`.

The approval names the failed deployment, the rollback target deployment, the binding, the current and rollback task definitions, both image digests, the account, region, cluster, service, environment, and risk `HIGH`. Approval to move deployment C to deployment B does not authorize deployment A.

`deployment.rollback` is granted to MANAGER and to OWNER/ADMIN. OPERATOR, DEVELOPER, and VIEWER can plan and read health. They cannot execute a rollback or invalidate a candidate.

A rollback is eligible only when the source deployment failed or is degraded, the binding is still active and still names the same service, a verified-good candidate exists, and ECS is not already rolling the service back. An in-flight deployment is `CONFLICT`. The same service lock used by Phase 14 covers rollback.

Invalidating a candidate requires `deployment.rollback`. It does not change ECS. It only removes that row from the candidate list.
