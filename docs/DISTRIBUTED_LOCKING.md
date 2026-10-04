# Distributed locking

Resource locks are rows in `control_locks`: organization, resource type, resource id, owner, fencing token, expiry, execution id. Locks are not organization-wide.

Multiple resources are acquired in sorted `type` + `id` order. The lease expires. A stale owner cannot release or mutate after the token changes.

Lock mode:

- `CONFLICT` fails the second execution. High-risk work is forced to this mode.
- `WAIT` moves the execution to `WAITING` and tries again after a deterministic backoff.
- `QUEUE` puts it back on the queue with the same backoff.

Reads do not take locks. Mutations of different resources can both complete. High-risk mutations of the same resource cannot.

Phase 20 plan locks and Phase 15 deployment locks are unchanged.
