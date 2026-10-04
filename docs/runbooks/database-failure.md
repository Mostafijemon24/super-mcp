# Database failure

Detection: readiness `UNAVAILABLE` when the database check fails. A submit during an outage returns `INTERNAL` once.

Containment: stop claiming. The control plane does not loop on a failed insert.

Recovery: restore Postgres connectivity. Queued rows that were committed remain. Uncommitted submits must be retried by the client with the same idempotency key.

Verification: `/ready` dependencies pass, RLS still hides tenant B from tenant A, and `verifyAudit` passes.

Post-incident: confirm `statement_timeout` is still 30 seconds on tenant transactions so a stuck query cannot retry forever.
