# Audit

`control_audit` is append-only for the application role: `SELECT`, `INSERT`, and a retention `DELETE`. There is no `UPDATE` grant and no update policy. A direct `UPDATE` changes zero rows. A fresh `DELETE` without the retention GUC changes zero rows.

Each row stores `prev_hash` and `row_hash` where `row_hash = SHA-256(prev || canonical fields)`. `verifyAudit` walks the chain. Changing a stored action without recomputing the hash fails verification. The database owner can still rewrite rows; the chain detects that rewrite. This is integrity detection, not a tamper-proof ledger.

Search filters are time, plan, execution, actor, provider, capability, and outcome. Export passes rows through the existing redactor. Tokens, passwords, cookies, and raw credentials are not fields on the record.

Retention purge records `action=purged` with counts only. It does not delete `UNKNOWN`, `RECOVERY_REQUIRED`, or other active executions. Dead letters wait for `deadLetterRetentionMs`.
