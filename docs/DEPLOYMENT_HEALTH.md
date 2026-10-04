# Deployment health

Health is a stored observation. It is not the HTTP status of `UpdateService`.

Statuses:

- `UNKNOWN` — not enough evidence, or a deploy is still rolling
- `HEALTHY` — the service is on the recorded task definition, the image digest matches, the rollout is complete, and running count equals desired count
- `DEGRADED` — the task definition matches and the rollout completed, but the task counts are not steady
- `FAILED` — the rollout failed, or the service is not on the expected task definition and is not moving
- `RECOVERING` — an ECS rollback is in progress, or a failed deployment is moving again
- `RECOVERED` — a previously failed deployment is now steady on a verified target

`FAILED` does not jump to `HEALTHY`. A later steady observation becomes `RECOVERED`.

Every change stores evidence: ECS service-deployment status, rollout state and reason, whether the task definition and image digest matched, desired/running/pending counts, and the circuit breaker as read. Identical polls do not append another event.

`deployment.health` returns the stored observation. `deployment.health.refresh` re-reads the bound ECS service and service-deployment history, then persists the result. Neither tool accepts a health URL.

ECS service-deployment statuses are kept as AWS returns them, including `PENDING`, `IN_PROGRESS`, `SUCCESSFUL`, `STOPPED`, `STOP_REQUESTED`, `ROLLBACK_REQUESTED`, `ROLLBACK_IN_PROGRESS`, `ROLLBACK_SUCCESSFUL`, and `ROLLBACK_FAILED`. Classic rollout state (`IN_PROGRESS`, `COMPLETED`, `FAILED`) is stored beside that status. `STOP_IN_PROGRESS` is kept if a response includes it.

A deployment is `VERIFIED_GOOD` only after `DEPLOYED`, `ROLLED_BACK`, or `AWS_MANAGED_ROLLED_BACK`, with a verification timestamp and no invalidation. `PENDING_VERIFICATION` is not verified-good. Invalidation is explicit, or it follows a later verification failure. Age alone does not invalidate a candidate.
