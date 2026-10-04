# Deployment state machine

Phase 14 deploy states are unchanged:

```text
APPROVED → EXECUTING → PENDING_VERIFICATION → DEPLOYED
                    ↘ VERIFICATION_FAILED | FAILED
```

`VERIFICATION_FAILED` cannot become `DEPLOYED`. A later independent read may move `DEPLOYED` to `VERIFICATION_FAILED`, which also removes it as a rollback candidate.

Rollback states:

```text
APPROVED → ROLLING_BACK → ROLLED_BACK
                       ↘ ROLLBACK_PENDING_VERIFICATION → ROLLED_BACK
                       ↘ ROLLBACK_FAILED
                       ↘ RECOVERY_FAILED
                       ↘ FAILED
```

`ROLLED_BACK` can later become `VERIFICATION_FAILED` if an independent read no longer matches. It cannot be produced from `ROLLBACK_FAILED` or `RECOVERY_FAILED`.

AWS observation:

```text
APPROVED → AWS_MANAGED_RECOVERY → AWS_MANAGED_ROLLED_BACK
                                ↘ RECOVERY_FAILED
```

A first observation that is already finished may pass through `AWS_MANAGED_RECOVERY` in the same refresh. `AWS_MANAGED_ROLLED_BACK` is not called `ROLLED_BACK`. The provenance field records who performed the change.

Health is a separate field on the same row (`UNKNOWN`, `HEALTHY`, `DEGRADED`, `FAILED`, `RECOVERING`, `RECOVERED`). Changing health does not by itself change the deployment status. `PLAN_CREATED`, `ROLLBACK_PLAN_CREATED`, `APPROVAL_REQUIRED`, and `BLOCKED` are tool results, not stored rows.
