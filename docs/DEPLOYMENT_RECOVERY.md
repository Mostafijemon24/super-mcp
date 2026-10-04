# Deployment recovery

Recovery has its own row and its own state. The original failure stays failed.

Super MCP controlled rollback:

```text
APPROVED → ROLLING_BACK → ROLLED_BACK
```

`ROLLED_BACK` is recorded only after a fresh ECS read shows the verified-good task definition, a completed or successful rollout, a matching image digest, and healthy task counts. `UpdateService` success is not that state.

If the service stays on the old revision, the row is `ROLLBACK_FAILED` and the tool returns `VERIFICATION_FAILED`. If the rollout completes but the tasks are not healthy, or the artifact can no longer be checked, the row is `RECOVERY_FAILED`. If polls end while the rollout is still in progress, the row is `ROLLBACK_PENDING_VERIFICATION` and the service lock stays held. The mutation is not retried.

`ROLLBACK_FAILED` and `RECOVERY_FAILED` cannot move to `ROLLED_BACK`. Another attempt is a new approved execution.

AWS-managed rollback is a different row with `provenance = AWS_MANAGED`:

```text
APPROVED → AWS_MANAGED_RECOVERY → AWS_MANAGED_ROLLED_BACK
```

Super MCP writes that row while refreshing health. It does not call `UpdateService`. `AWS_MANAGED_ROLLED_BACK` is used only when the landed task definition is one of this binding's verified-good deployments and the service is steady. A successful ECS rollback onto any other revision is `RECOVERY_FAILED`. `ROLLBACK_FAILED` from ECS is also `RECOVERY_FAILED`.

While ECS reports `ROLLBACK_REQUESTED` or `ROLLBACK_IN_PROGRESS`, a Super MCP rollback is `RECOVERY_IN_PROGRESS` and does not start a second change.

EventBridge deployment events are not required. The health record stores the service-deployment status so a later event source can call the same decision. Polling is the Phase 15 mechanism.
