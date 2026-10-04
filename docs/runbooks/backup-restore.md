# Backup restore

Detection: database loss, failed audit chain, or a restore drill.

Containment: stop workers so they do not claim against a half-restored database.

Recovery:

1. Restore Postgres.
2. Run migrations, including `0010_control_plane.sql`, without editing older files.
3. Restore the logical control-plane snapshot per organization with that organization's key.
4. Do not mix this with Organization Snapshot or website backup.

Verification: tenant A cannot see tenant B; a queued execution is still queued; `verifyAudit` passes; readiness is `ready` only when the database and secret provider are up.

Post-incident: write down the snapshot time (RPO is that age) and the elapsed restore. The fixture measured `logicalRtoMs=0` for the in-process snapshot only. Do not publish that number as a production database RTO.

Credential loss during restore: if the key id is revoked, decrypt fails. Restore the key provider before the snapshot, or the ciphertext stays unreadable by design.
