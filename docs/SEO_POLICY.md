# SEO — Policy, Risk & Scoring

## Pipeline

Every SEO tool flows through the frozen pipeline:

```
RESOLVE → STATUS → AUTHORIZE → VALIDATE INPUT → POLICY → CONNECTION → SCOPE
  → PROVIDER → APPROVAL → EXECUTE → VALIDATE OUTPUT → VERIFY → AUDIT
```

For Phase 10's read-only tools, APPROVAL and VERIFY are non-applicable (no
mutations) — but the tools still pass through AUTHORIZE, POLICY, CONNECTION/SCOPE
(for Search Console), PROVIDER availability, and AUDIT. No tool bypasses tenant
context, authorization, the registry, the executor, or audit (§63).

## Risk levels (§39)

| Kind | Risk | Approval | Verification |
| --- | --- | --- | --- |
| Reads / checks / reporting | `READ` | no | no |
| `seo.action.plan` | `LOW` | no | no (read-only plan) |
| Future SEO mutations | `HIGH` (op-dependent) | yes | yes |

## Action planning (§31, §32, §33)

`seo.action.plan` is **read-only**. It turns findings into proposed actions, each
with: `target`, `operation`, `reason`, `evidence`, `risk`, `requiresApproval`,
`reversible`, `rollbackStrategy`, `verificationStrategy`, and `executable: false`
(there are no SEO mutation tools yet). The analysis engine may *recommend* "add a
meta description" but **never** changes it (§32). When mutation tools arrive they
must use `authorize → validate → policy → approval → execute → verify → audit`
(§33).

## SEO Health Score model (§10, §44)

A **deterministic**, documented metric — explicitly **not** an official "Google SEO
score". Model `v1.0.0`:

- Each factor has a fixed weight (weights sum to **100**).
- State multiplier: `PASS = 1.0`, `WARN = 0.5`, `FAIL = 0.0`.
- `UNKNOWN` factors (no evidence) are **excluded** from numerator and denominator —
  missing evidence never silently penalizes.
- `value = round(100 × Σ(weightᵢ × multiplierᵢ) / Σ(weightᵢ))` over included factors.
- Grade: A ≥ 90, B ≥ 75, C ≥ 60, D ≥ 40, else F.

| Factor | Weight |
| --- | --- |
| https | 5 |
| indexable | 15 |
| title_present | 15 |
| title_length | 5 |
| meta_description_present | 10 |
| meta_description_length | 5 |
| single_h1 | 10 |
| canonical_present | 8 |
| image_alt_coverage | 7 |
| structured_data | 8 |
| internal_links | 7 |
| content_depth | 5 |

Identical evidence + identical model version ⇒ identical score (tested). No
LLM-generated score.
