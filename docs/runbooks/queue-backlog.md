# Queue backlog

Detection: alert `queue_backlog`, or `queue_depth` at `queueBacklogAlert`.

Containment: submits fail with `QUOTA_EXCEEDED` once `maxQueued` is reached. Do not raise the organization quota above the system maximum.

Recovery: add worker ticks up to `workerConcurrency`. Inspect `RETRY_WAIT` and provider circuit state before adding attempts.

Verification: depth falls and new submits return `QUEUED` rather than `QUOTA_EXCEEDED`.

Post-incident: record the quota values used. Do not disable RLS to drain the queue.
