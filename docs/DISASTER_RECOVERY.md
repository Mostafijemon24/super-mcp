# Disaster recovery

| Loss | What happens |
| --- | --- |
| Worker | Lease expires. Another worker claims. Fencing rejects the old worker. A sent mutation stays `UNKNOWN` or `RECOVERY_REQUIRED`. |
| API process | Queued rows remain in Postgres. The next process claims them. |
| Queue | The queue is Postgres. It is inside the database backup. There is no external queue to rebuild. |
| Database | Restore the database, run migrations, then the RLS, audit-chain, and execution-state checks in the backup test. |
| Credential provider | Decrypt fails for envelopes of a revoked or missing key. New executions cannot reveal secrets. Old plaintext is not logged. |

Incident sequence for each case: detect from health, lease expiry, or audit verification; contain by stopping claims or revoking the credential; recover by lease reclaim, restore, or operator `reconcile` / `cancel` / `resolve`; verify tenant isolation and audit chain; record the purge or recovery audit row.

Do not invent a production rollback. Deployment recovery stays on the Phase 15 verified-good path.
