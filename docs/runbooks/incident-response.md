# Incident response

Use the matching runbook for the failing component, then record an audit row that contains the action and a hash of the operator reason. Do not put tokens, passwords, OAuth codes, cookies, or API keys in the ticket, the alert, or the audit payload.

| Incident | First response |
| --- | --- |
| Credential leak | Revoke the credential in the vault and at the provider. `SecretKeyProvider.revoke` refuses decrypt for a leaked key. Start new executions only with a new `kid`. |
| Provider outage | See `provider-outage.md` and `mcp-server-outage.md`. Leave possibly-sent mutations in `UNKNOWN` or `RECOVERY_REQUIRED`. |
| Database outage | See `database-failure.md`. Restore from the last verified backup. Migrations are forward-only. |
| Queue outage | The queue is Postgres. See `queue-backlog.md`. There is no second queue to drain. |
| Worker failure | See `worker-stuck.md`. Lease expiry lets another worker claim. A fenced worker cannot commit. |
| Deployment failure | See the Phase 15 verified-good rollback. Do not point production at an arbitrary artifact. |
| Cross-tenant access | Stop claims, preserve the audit chain, and treat the event as a security incident. Do not delete audit rows to hide it. |
| Audit anomaly | See `audit-integrity-failure.md`. `verifyAudit` detects a broken hash chain. The app role has no `UPDATE` on `control_audit`. |

Break-glass remains `operations.recover` with a short reason. It does not disable RLS, authorization, policy, approval, or verification.
