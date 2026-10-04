# GitHub Verification

An HTTP `200`/`201` from GitHub is **never** treated as proof of success (§40).
Every mutation is independently verified by re-reading live state. The executor's
VERIFY stage runs `tool.verify`; a `false` result raises `VERIFICATION_FAILED`.

## Per-operation verification

| Mutation | Verification |
| --- | --- |
| `issue.create` | create → read the issue back → compare title. |
| `issue.update` | read-before → update → read-after (state/fields reflect the change). |
| `pull-request.create` | validate head/base → create → read back → compare. |
| `pull-request.update` | read-before → update → read-after. |
| `pull-request.merge` | read PR (must be open, not already merged) → bind `expectedHeadSha` → merge with sha → read PR back → require `merged === true`. |
| `actions.run.rerun` | read run → rerun → read run → `PENDING_VERIFICATION` (active / attempt advanced only). |
| `file.update` | read current sha → require `expectedSha` match (else `CONFLICT`) → put → read back → confirm sha **changed**. |

## The "lying provider" guarantee (§51)

If the provider/transport reports success but live state disagrees (e.g. a merge call
returns `merged:true` but a read-back shows the PR is still open), the verify hook
returns `false` and the operation fails with `VERIFICATION_FAILED`. This is covered by
a dedicated e2e test that injects a lying merge response.

## `PENDING_VERIFICATION` vs verified

Asynchronous outcomes (workflow rerun) cannot be synchronously proven successful.
They return `PENDING_VERIFICATION` — the caller must poll run status later. Super MCP
never claims an async job "succeeded" at trigger time.

## Verification tool

`github.mutation.verify` lets a caller re-confirm a prior mutation out-of-band by
re-resolving the target and re-reading live state, returning a `VerificationState`.
