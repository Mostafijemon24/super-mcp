# Audit integrity failure

Detection: `verifyAudit` returns false. Alert kind for an operator-run check is `audit_integrity` when an operator records one; the automatic check is `verifyAudit`.

Containment: stop purge and stop treating the chain as intact. Do not grant `UPDATE` on `control_audit`.

Recovery: restore the audit rows from the last snapshot whose `verifyAudit` passed. Do not recompute hashes over a tampered action and call it repaired unless the restore source itself verified.

Verification: app-role `UPDATE` still affects zero rows. The restored chain returns true. Tenant B still cannot read tenant A.

Post-incident: record the execution ids in the broken range and the snapshot id used. Do not export secret values while investigating.
