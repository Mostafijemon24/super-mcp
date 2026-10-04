# Backup and restore

## What is in the logical snapshot

For one organization: executions, audit chain, and usage events. The snapshot is encrypted with that organization's id as AAD. It does not contain credential plaintext.

Organization Snapshot (product recovery) and website or cloud backup stay separate systems. This snapshot is the control-plane backup.

## Tested procedure

1. Take `snapshot(organizationId)`.
2. Remove that organization's control-plane rows.
3. Confirm the other organization is still present.
4. `restore` the snapshot.
5. Confirm state and audit chain.
6. Confirm the other organization's key cannot decrypt the snapshot.

Measured fixture result: `logicalRtoMs=0`. The test fails at 2 seconds. Production Postgres restore time is not claimed.

The database test also deletes and reinserts a control-plane row on Postgres, then checks RLS still hides it from the other tenant.

## RPO

The recovery point is the snapshot. Production RPO is the age of the latest snapshot an operator has verified. Logical snapshots are not WAL archiving and are not point-in-time recovery. A go-live that needs a tighter RPO has to provision managed Postgres backup with WAL or PITR first. That backup is not configured in this repository.

## RTO

Tested logical RTO for the in-process fixture is under 2 seconds (observed 0ms). A full database restore RTO is the time of the operator's Postgres restore plus migration plus the RLS checks above, and was not measured against a production-sized database.

## Backup rules

Encrypt, restrict access, keep the tenant id in the AAD, and retain snapshots on the same schedule as `auditRetentionMs` unless an operator sets a stricter schedule. A backup is not treated as ready until the restore checks pass.
