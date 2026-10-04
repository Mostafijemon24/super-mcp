# Meta Ads — Independent Verification

A successful Meta API mutation response is **NOT** proof (§28). Every Meta mutation
is independently verified by re-reading live state through the executor's `verify`
hook; a failed verification throws `VERIFICATION_FAILED` and the mutation is audited
as a FAILURE.

## Read-after-write

| Mutation | Verification |
| --- | --- |
| `metaads.campaign.update` | re-read the campaign; `status === expected`? |
| `metaads.adset.update` | re-read the ad set; `status === expected`? |
| `metaads.budget.update` | re-resolve budget ownership + re-read; `dailyMinor === requested`? |

The service also validates the write envelope (`assertMutateOk`) — a 2xx with no
acknowledged id is treated as a failure, not success.

## The lying-provider guarantee (§67)

The required lying-provider test is implemented: a controlled transport returns
`{ success: true }` for a status change but the follow-up read still returns the old
state. The executor's post-execution `verify` re-reads, sees the mismatch, and the
call fails with `VERIFICATION_FAILED` — never `SUCCESS`. The underlying state is
confirmed unchanged and the attempt is audited as FAILURE.

## Eventual consistency (§29)

Verification is a live re-read. For eventually-consistent fields the verification
abstraction is designed to support bounded polling (max attempts / backoff /
timeout) classifying a terminal `PENDING_VERIFICATION` when the platform has
accepted a mutation but observable state has not yet converged. Phase 11 uses a
single immediate re-read (sufficient for status/budget, which converge
synchronously in Meta); `PENDING_VERIFICATION` is reserved in the result model and
is **never** reported as VERIFIED prematurely.

## Partial failure (§30)

Phase 11 mutations are single-target (one campaign/ad set/budget), so there is no
batch partial-success ambiguity. The write envelope check ensures a non-acknowledged
mutation is surfaced as `REMOTE_ERROR`, never as generic success.

## Standalone verification

`metaads.mutation.verify` lets a caller independently confirm a prior mutation's
end-state (campaign status, ad set status, or budget) by re-reading live state —
returning `{ verified, actual, verificationState }`.

## Audit (§64)

Every execution (success or failure) is recorded to the append-only audit log with
organization, principal, tool, provider, risk, decision, result, duration, and
request id. Secrets are redacted; the Meta `fbtrace_id` is preserved on results for
provider-side correlation.
