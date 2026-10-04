# Durable execution

States: `QUEUED`, `CLAIMED`, `RUNNING`, `WAITING`, `VERIFYING`, `COMPLETED`, `FAILED`, `RETRY_WAIT`, `UNKNOWN`, `CANCELED`, `EXPIRED`, `RECOVERY_REQUIRED`, `DEAD_LETTER`.

Transitions are listed in `EXECUTION_TRANSITIONS`. `COMPLETED → RUNNING` is rejected. There is no generic `updateExecution(state)`.

Crash behavior:

| Injection | Provider called | Next step |
| --- | --- | --- |
| `before_send` | no | lease expiry, then one retry |
| `after_send` | yes | `UNKNOWN`, no automatic retry |
| `during_verify` | yes | resume verification, no second call |
| thrown mutation | treated as possibly sent | `UNKNOWN` |
| thrown idempotent read | not committed | `RETRY_WAIT` until the attempt or duration budget, then `DEAD_LETTER` |

Idempotency key: SHA-256 of organization, capability, target, operation, and client key. A duplicate returns the existing execution until the retention window. A possibly-sent mutation cannot use `retry-safe`.

A second `ControlPlane` bound to the same `PgControlStore` reads the committed row. Lease expiry is compared to the worker clock passed into the claim, not to a payload tenant id. Resource lists are stored on the execution so a restarted worker locks the same resources.

`COMPLETED` is recorded only when verification passes. Unknown verification becomes `UNKNOWN` or `RECOVERY_REQUIRED`.

Estimated cost and actual cost are separate fields. Unknown actual cost stays null.
