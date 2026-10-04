# Deployment verification

`UpdateService` success is not `DEPLOYED`. The verifier reads the ECS service again and ignores the mutation response as a success verdict.

Stored states:

```text
APPROVED → EXECUTING → PENDING_VERIFICATION → DEPLOYED
```

Failure branches from those states are `FAILED`, `CONFLICT`, and `VERIFICATION_FAILED`. `VERIFICATION_FAILED` cannot move to `DEPLOYED`. A later independent read may move `DEPLOYED` to `VERIFICATION_FAILED` when ECS is no longer on the recorded task definition. `PLAN_CREATED`, `APPROVAL_REQUIRED`, and `BLOCKED` are tool outcomes and are not stored as deployment rows. Preflight failures do not insert a row.

`DEPLOYED` requires all of:

1. The service task definition is the target ARN.
2. That deployment's rollout state is `COMPLETED`.
3. Desired count is greater than zero, running count equals desired count, and pending count is zero.
4. Rollout state is not `FAILED`.

Other outcomes:

- Rollout `FAILED`, or the service is still on the old revision with no in-progress deployment of the target: `VERIFICATION_FAILED`.
- Rollout `IN_PROGRESS`, or the service is on the target but not yet healthy: keep polling.
- Polls exhausted: `PENDING_VERIFICATION`. A timeout is not success.
- `UpdateService` returns success while the service stays on the old revision, or ECS reports `COMPLETED` for a different task definition: `VERIFICATION_FAILED`.

Polling defaults are a 2 second initial delay, a 5 second interval, and 6 reads. There is no unbounded poll. `UpdateService` uses an AWS client with `maxAttempts: 1`. Throttling and provider outages during polling become `PENDING_VERIFICATION` when the mutation may already have been accepted. A definite `RATE_LIMITED`, `SCOPE_REQUIRED`, `NOT_FOUND`, or `FORBIDDEN` from `UpdateService` marks the row `FAILED`, releases the lock, and does not retry the mutation.

`deployment.verify` and `deployment.mutation.verify` load the stored deployment and read ECS again. They share one verification method.

Phase 14 does not roll back. A failed rollout stays `VERIFICATION_FAILED`.
