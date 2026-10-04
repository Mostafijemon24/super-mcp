# Cloud verification

Phase 13 tools are observations. `aws.connection.test`, `aws.health.summary`,
`aws.cloudwatch.metric.get`, `cloudflare.connection.test`, `cloudflare.ssl.status`,
and `cloudflare.health.summary` return `consistency: OBSERVED`.

`CLOUD_CONSISTENCY.PENDING_VERIFICATION` exists so a later mutation can say "the
API accepted this" without claiming the cloud has converged. AWS and Cloudflare are
both eventually consistent for many writes. This phase does not poll, because it
does not mutate. Unbounded polling is not implemented.

An HTTP 200 is not treated as proof of a change, because no change is attempted.
Health sources that lack scope are reported `unavailable` with the error code
instead of being dropped or marked healthy.

Read-after-write for a future mutation is fixed as:

```text
READ → POLICY → APPROVAL → MUTATE → READ → VERIFY
```

Approval must match `CloudApprovalTarget` field for field, including the resource
ARN. That helper is unit-tested. No mutation is wired to it yet.
