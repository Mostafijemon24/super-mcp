# Workers

A worker is `{ workerId, organizationId }`. The organization comes from the worker identity, not from a queue payload. `claim` filters `organization_id` and row-locks with `SKIP LOCKED`.

Lease fields: `lease_owner`, `lease_expires_at`, `fencing_token`. Heartbeat must be shorter than the lease. Config that breaks that rule fails startup.

On heartbeat loss another worker may claim only after expiry. The token increments, so the old worker cannot heartbeat, complete, or release the new owner's lock.

Polling interval defaults to 1 second. A second claim inside that interval returns nothing. Tests set the interval to 0. There is no busy loop.

`workerConcurrency` defaults to 2 and is 1 in unit tests. The in-process load ran 4 workers over 30 jobs.

Worker health tracks heartbeat time, active claims, failures, and lease expiry. Lease expiry emits a `worker_death` alert with a code and no payload.
