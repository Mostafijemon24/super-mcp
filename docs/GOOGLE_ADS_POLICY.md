# Google Ads — Policy, Approval & Budget Guardrails

Google Ads mutations do not get a bespoke authorization system. They flow through
the frozen pipeline:

```
RESOLVE → STATUS → AUTHORIZE → VALIDATE INPUT → POLICY → CONNECTION → SCOPE
  → PROVIDER → APPROVAL → EXECUTE → VALIDATE OUTPUT → VERIFY → AUDIT
```

The PolicyEngine and the approval gate remain authoritative. The budget
guardrails below are **policy configuration** that feeds those gates — they are
**not** hardcoded business rules living inside the mutation code.

## Mutation gating

Both `googleads.campaign.update` and `googleads.budget.update` declare:

- `riskLevel: HIGH`
- `requiresApproval: true`
- `supportsVerification: true`

So every mutation requires an approval decision and an independent verification
step before it is considered done.

## Budget guardrails (`budget.ts`)

Budgets are in **micros** (1 currency unit = 1,000,000 micros).
`computeBudgetChange(old, new)` yields `{ oldMicros, newMicros, deltaMicros,
percentChange, direction }`. `classifyBudgetChange(change, config)` returns a
`BudgetRisk` with reasons.

Thresholds are **env-overridable policy config** (`loadBudgetGuardrails`):

| Risk | Default condition | Env override |
| --- | --- | --- |
| `NORMAL` | decrease / no-op / ≤ moderate | — |
| `ELEVATED` | increase > 20% | `GA_BUDGET_MODERATE_PCT` |
| `HIGH` | increase > 100% | `GA_BUDGET_HIGH_PCT` |
| `BLOCKED` | increase > 1000% **or** absolute increase ≥ 1000 units/day | `GA_BUDGET_BLOCK_PCT`, `GA_BUDGET_BLOCK_ABS_MICROS` |

The **most severe** signal wins. Decreases and no-ops are always `NORMAL`.

### Worked example (the required test)

`+$50 → $500` is a **+900%** increase → `HIGH` risk → high-risk approval is
required. (This exact scenario is asserted in the end-to-end suite.)

### Extreme changes require explicit confirmation

When risk is `BLOCKED` (e.g. `+5000%`), `requiresExplicitConfirmation` is true.
`GoogleAdsService.updateBudget` refuses to proceed unless the caller passes
`confirmLargeChange: true`; otherwise it returns an approval-required result
rather than silently applying the change. This is a **second** gate on top of the
normal approval flow.

## Scope enforcement

Before any provider call, the service asserts the connection holds the required
scope (`assertScope`). A missing scope throws `SCOPE_REQUIRED` — never a silent
downgrade to a read or a partial action.

## Partial failures & idempotency

- Mutations send `partialFailure: true`; `assertMutateOk` inspects
  `partialFailureError` / empty results and raises `PARTIAL_FAILURE` or
  `REMOTE_ERROR` rather than reporting a false success.
- Reads are idempotent; mutations are **not** (`isIdempotent: false`) and declare
  no rollback, so they are only ever executed behind approval + verification.
