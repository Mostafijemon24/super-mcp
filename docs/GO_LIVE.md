# Go-live checklist

Status: **NO-GO**. No item below is waived. An unchecked item stays a condition until an operator produces evidence.

| Check | State |
| --- | --- |
| Production database provisioned, TLS, pool, timeouts | Open |
| RLS verified on that database | Open. Local test database RLS passed in Phase 22. |
| Backup job produces a restorable artifact | Open |
| Restore tested on a production-like staging database | Open |
| RPO agreed, and WAL or PITR installed if the agreement is tighter than snapshot age | Open |
| RTO measured on that restore, including startup and readiness | Open |
| Production `SecretKeyProvider` other than the local key file | Open |
| Secret rotation rehearsed on staging for database, key, and one provider credential | Open |
| TLS certificate, chain, minimum protocol, and ciphers verified | Open |
| Gateway deployed by the real supervisor, with authentication enabled | Open |
| At least two workers on staging | Open |
| Queue, leases, and fencing observed on that staging database | Open |
| Rate limits and quotas left at the fail-closed defaults | Satisfied in code |
| Logs, metrics, dashboards, and the required alerts connected | Open |
| Audit retention set from an operator requirement | Open. Code default is 90 days and does not delete active or recovering rows. |
| Dependency decisions recorded | Satisfied. See `PHASE_23.md`. |
| Immutable artifact: commit, lockfile hash, image digest | Open. No image digest. |
| Staging validation | Open. No staging environment. |
| Rollback rehearsed on staging with verified-good history | Open |
| Incident runbooks | Satisfied as documents. Not rehearsed on staging. |
| Live credentials in the secret store | Open. Not configured. |
| Provider smoke tests | Open. Not activated. |
| Planner read-only, then one approved low-risk mutation | Open |
| Security review of the live environment | Open |

## Conditions

| Condition | Severity | Owner | Deadline |
| --- | --- | --- | --- |
| Provision staging that does not share production data or provider accounts | Critical | operator | Before any production mutation |
| Provision Postgres backup with WAL or PITR, and measure restore RTO on a production-like copy | Critical | operator | Before any production mutation |
| Put database URLs, `MASTER_ENCRYPTION_KEY` or a KMS-backed `SecretKeyProvider`, and provider credentials in the secret store | Critical | operator | Before any production mutation |
| Deploy two workers and an authenticated gateway with the real supervisor | Critical | operator | Before any production mutation |
| Run read-only provider checks, then at most one approved low-risk mutation | Critical | operator | Before declaring GO |
| Keep Vitest and Vite out of the production install. Do not run the Vitest UI on a reachable port. | High | operator | Before any production mutation |

A critical condition left open is a NO-GO. This repository has no separate security owner who has accepted those conditions.
