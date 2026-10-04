# Observability

`correlation()` returns request id, plan id, step id, execution id, organization id, capability id, provider, connection, and verification state.

Counters, with no plan id, URL, prompt, or token label:

- `execution_started_total`
- `execution_completed_total`
- `execution_failed_total`
- `execution_unknown_total`
- `execution_recovery_total`
- `execution_duration_ms` (bounded sample)
- `queue_depth`
- `queue_wait_duration_ms`
- `worker_lease_expired`
- `lock_conflict`
- `lock_wait`
- `quota_block`
- `rate_limit`
- `verification_failure`
- `approval_expired`

Alert rows are `{ kind, code, organizationId, createdAt }`. Kinds include queue backlog, worker death, provider failure, quota abuse, and verification failure. They carry no secret payload and do not call an external notifier. Existing notification delivery is unchanged.

Health states are `HEALTHY`, `DEGRADED`, `UNAVAILABLE`, and `RECOVERING`. Liveness means the process is up. Readiness requires database, queue, valid config, and the secret provider. Optional provider credentials do not flip readiness.

Gateway `/health` stays process liveness. `/ready` stays the gateway readiness payload. MCP transport routes do not get CSP or HSTS. Other routes set `X-Content-Type-Options`, `Referrer-Policy`, and `X-Frame-Options`. JSON bodies are limited to 4mb.
