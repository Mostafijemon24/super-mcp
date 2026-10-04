# Lock stuck

Detection: `lock_wait` or `lock_conflict` climbing, executions sitting in `WAITING`.

Containment: do not delete the lock row by hand while its fencing token is current.

Recovery: locks expire at `expires_at`. The next acquire increments the token. The old owner’s release returns false and its mutation returns `LEASE_FENCED`.

Verification: two executions of the same resource do not both call the effect. Lock order in the log is sorted.

Post-incident: if a lock outlives its expiry because the clock is wrong, fix the clock. Do not grant a permanent lock.
