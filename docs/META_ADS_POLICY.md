# Meta Ads — Policy, Risk, Approval & Money

## Pipeline

Every Meta tool flows through the frozen pipeline (§38, §39):

```
RESOLVE → STATUS → AUTHORIZE → VALIDATE INPUT → POLICY → CONNECTION → SCOPE
  → PROVIDER → APPROVAL → EXECUTE → VALIDATE OUTPUT → VERIFY → AUDIT
```

Deny wins; the AI cannot override policy or self-approve.

## Risk levels (§39, §40)

| Kind | Risk | Approval | Verification |
| --- | --- | --- | --- |
| Reads / insights / connection test | `READ` | no | no |
| `metaads.campaign.plan` | `LOW` | no | no (read-only) |
| `metaads.campaign.update` / `metaads.adset.update` | `HIGH` | yes | yes |
| `metaads.budget.update` | `HIGH` | yes + guardrail | yes |

HIGH risk always routes through the approval gate (`DefaultPolicyEngine`). AI
`ctx.approval` is granted by the human approval step, never by the AI itself.

## Money representation (§24)

**No floating-point arithmetic is ever used for financial decisions.** Meta budgets
are integer **minor units** (e.g. USD `daily_budget` "5000" = $50.00). `currency.ts`:

- `minorUnitsPer(currency)` — 100 default, 1 for zero-decimal (JPY, KRW, …), 1000
  for three-decimal (KWD, BHD, …).
- `toMinorUnits(amount, currency)` — exact **decimal-string** scaling (so
  `12.34 → 1234`, not `1233.9999…`), rejects negatives and over-precise amounts.
- `parseMinorString` — integer-only parse of Meta's string budgets.

## Budget ownership resolution (§22)

Meta budgets live at the **campaign** level (CBO) OR the **ad set** level. The
system resolves actual ownership before mutating:

- `adsetId` with its own budget → ad set owns it.
- `adsetId` with no budget → its campaign owns it (CBO) → `REQUIRES_INPUT`
  directing to `campaignId`.
- `campaignId` holding a budget → campaign owns it.
- `campaignId` with no budget → its ad sets own it → `REQUIRES_INPUT` directing to
  `adsetId`.

Lifetime-budget targets return `CAPABILITY_NOT_SUPPORTED` in this phase (daily
updates only — narrow surface, §20/§21).

## Budget guardrails (§23, §25, §26)

Built on the **shared** `@super-mcp/core` financial policy (`computeAmountChange` +
`classifyFinancialChange`, integer minor units). Thresholds are env-overridable
configuration:

| Signal | Default | Result |
| --- | --- | --- |
| increase ≤ 20% | `META_BUDGET_MODERATE_PCT` | `NORMAL` |
| > 20% | | `ELEVATED` |
| > 100% | `META_BUDGET_HIGH_PCT` | `HIGH` |
| > 1000% | `META_BUDGET_BLOCK_PCT` | `BLOCKED` |
| ≥ +1,000,000 minor units | `META_BUDGET_BLOCK_ABS_MINOR` | `BLOCKED` |

Decreases/no-ops are `NORMAL`. A `BLOCKED` change requires an explicit
`confirmLargeChange` flag **even after approval** — e.g. $50 → $500 (+900%) is
`HIGH` (approval); $50 → $2550 (+5000%) is `BLOCKED` (approval + explicit
confirmation). The most severe signal wins.

## Read-before-write (§27)

Every mutation first reads live current state (status/budget) — the AI's claimed
current value is never trusted. Flow: `READ → SNAPSHOT → VALIDATE → POLICY →
APPROVAL → MUTATE → READ AGAIN → VERIFY → AUDIT`.

## Idempotency & retry (§41, §42)

Reads are idempotent (bounded transient retries allowed). Mutations are
`isIdempotent: false` and are **not** blindly retried; on uncertain outcome the
correct action is to re-read current state before deciding.
