# Plan recovery

Failures stay classified:

- a safe idempotent read may be tried once after `PROVIDER_UNAVAILABLE`
- a mutation is not retried
- `state: UNKNOWN` is a conflict and is not run again
- `VERIFICATION_FAILED` does not mark the plan `COMPLETED`
- `FORBIDDEN` and `SCOPE_REQUIRED` do not switch to another tool

`planner.replan` is allowed after `FAILED` or `PARTIALLY_COMPLETED`. It creates a new plan id, version, and hash, with `parentPlanId` set. If the new hash repeats an ancestor, the result is `PLANNER_LOOP_DETECTED`.

An equivalent fallback is selected only when the original capability is unavailable and `allowEquivalentFallback` is set. A higher cost moves the new plan to `APPROVAL_REQUIRED`. The fallback is not executed inside `replan`.

There is no hidden compensating mutation and no invented rollback.
