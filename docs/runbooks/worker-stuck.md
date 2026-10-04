# Worker stuck

Detection: worker heartbeat is older than the lease, or `worker_lease_expired` is increasing.

Containment: stop that worker process. Do not send it a completion.

Recovery: wait for `lease_expires_at`. Another worker's `claim` increments the fencing token. If `provider_sent` is true on a mutation, the row becomes `RECOVERY_REQUIRED` instead of running again.

Verification: the old fencing token receives `LEASE_FENCED`. Effect call count for that execution does not increase when the mutation was already sent.

Post-incident: audit action `lease_expired`. Do not copy provider payloads into the note.
