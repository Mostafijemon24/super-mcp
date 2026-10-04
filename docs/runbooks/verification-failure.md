# Verification failure

Detection: `verification_failure` and state `RECOVERY_REQUIRED` or `UNKNOWN`. The execution is not `COMPLETED`.

Containment: do not retry a mutation just because verification failed.

Recovery: `reconcile` or `resolve`. `resolve` cancels and records a hashed reason. It does not mark success. Browser loss is `BROWSER_SESSION_LOST`; start a new ephemeral session through the planner, and do not restore cookies.

Verification: `pending_verified` is false or null on the failed row. A crashed verification resumes from `VERIFYING` without a second provider call.

Post-incident: audit `recovery` or `resolved`. Deployment verification stays on the Phase 15 contract.
