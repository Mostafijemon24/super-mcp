# Google Ads — Independent Verification (Read-After-Write)

Super MCP never trusts a mutation's own success signal. For Google Ads this is
critical: an HTTP 200 and a well-formed Google mutation response do **not** prove
the end state is what the AI asked for.

## The rule

> **Never** trust HTTP 200 or the Google mutation response alone. Re-read the
> live state and compare. On mismatch, fail with `VERIFICATION_FAILED`.

## Read-before-write, read-after-write

Each mutation follows the full cycle:

1. **Read current state** (budget amount or campaign status) from the API.
2. **Snapshot** it (used for delta/risk and audit).
3. **Validate** input, run **policy** + guardrails, check **scope**.
4. **Approval** gate (HIGH risk).
5. **Execute** the mutation (`campaigns:mutate` / `campaignBudgets:mutate`,
   `partialFailure: true`).
6. **Read the actual state again** independently.
7. **Compare** the re-read value to the requested value.
8. **Audit** the whole operation.

## Where verification lives

- The tool definitions set `supportsVerification: true` and provide a `verify`
  hook. The **executor** calls `verify` after `EXECUTE`; a `false` result causes
  the pipeline to emit `VERIFICATION_FAILED`.
- `googleads.campaign.update.verify` re-reads the campaign status and compares.
- `googleads.budget.update.verify` re-reads the budget micros and compares.
- `googleads.mutation.verify` is a standalone READ tool that performs the same
  independent re-read on demand (`kind: campaign_status | budget`).

## Proof: the "lying provider" test

The end-to-end suite uses a **stateful** fake Google Ads transport
(`FakeGoogleAds`): real mutations change its state, so verification actually
re-reads the mutated value. A `lie = true` mode makes the transport **report
success while leaving the underlying state unchanged** — exactly a lying API.

- Normal mode: approved mutation → re-read matches → verified → audited.
- Lying mode: the mutation "succeeds" but the re-read does **not** match → the
  pipeline returns **`VERIFICATION_FAILED`**, not success.

This is the Google Ads equivalent of the WordPress lying-connector test and is
the concrete evidence that Google Ads sits inside the universal execution model
with no verification bypass.

## Service-level guards

Beyond the executor's `verify` hook, `GoogleAdsService.verifyCampaignStatus` /
`verifyBudget` return `{ verified, ... }` by comparing re-read state to the
request, and `assertMutateOk` rejects partial failures / empty mutate results so
a provider error can never masquerade as success.
