# Meta Ads Provider (Phase 11)

Meta Ads is Super MCP's **second financial advertising provider** (after Google
Ads) and its second OAuth/API-native vertical. It rides the **one** universal
pipeline with no bypass:

```
Provider → Connection → Registry → Authorization → Policy → Approval
  → Execute → Verify → Audit
```

## Hierarchy (never flattened, §14)

```
Meta Connection
  └── Business Portfolio
        └── Ad Account (act_…)
              └── Campaign
                    └── Ad Set
                          └── Ad
```

## Package layout (`@super-mcp/meta-ads`)

| File | Responsibility |
| --- | --- |
| `api-version.ts` | Centralized Graph/Marketing API version (v26.0) + OAuth endpoints + scopes |
| `scopes.ts` | Connection capability scopes + provider id |
| `currency.ts` | Currency-aware **integer** minor-unit conversion |
| `budget.ts` | Meta budget guardrails on the shared `@super-mcp/core` financial policy |
| `types.ts` | Normalized DTOs (Business/AdAccount/Campaign/AdSet/Ad/Budget/Insight) |
| `errors.ts` | Graph error → AppError normalization |
| `client.ts` | `MetaMarketingClient` — SSRF-locked, typed, cursor-paginated |
| `business-resolver.ts` | `MetaBusinessResolver` |
| `account-resolver.ts` | `MetaAdAccountResolver` |
| `insights.ts` | Validated insights query model |
| `provider.ts` | `MetaAdsProvider` + `MetaOAuthProvider` (long-lived token model) |
| `service.ts` | `MetaAdsService` orchestration brain |
| `tools.ts` | The 16 `ToolDefinition`s |

## Foundation reuse (no parallel systems, §3)

- **Auth/principal/registry/executor/policy/approval/audit**: the shared gateway + registry.
- **OAuth/connections/vault**: the generic `ConnectionManager` + `CredentialVault`
  (same subsystem as Google Ads / Search Console) — different provider id + token
  model. No `GoogleMegaProvider`, no second Meta auth system.
- **Financial policy**: the generic `@super-mcp/core` financial-mutation policy
  (§26) shared with Google Ads' guardrail semantics, on integer minor units.
- **SSRF/HTTP**: `@super-mcp/security` `assertSafeUrl`, host-locked to
  `graph.facebook.com`.

## Verified API facts (Oct 2026)

- Graph/Marketing API **v26.0** (released Jul 29, 2026). See
  [`META_ADS_AUTH.md`](./META_ADS_AUTH.md) for the token model and
  [`PHASE_11.md`](./PHASE_11.md) for the full verified-assumptions list.

## Related docs

- [`META_ADS_AUTH.md`](./META_ADS_AUTH.md) — OAuth + token lifecycle.
- [`META_ADS_ACCOUNTS.md`](./META_ADS_ACCOUNTS.md) — business/account discovery + resolution.
- [`META_ADS_TOOLS.md`](./META_ADS_TOOLS.md) — the 16 tools, permissions, scopes.
- [`META_ADS_INSIGHTS.md`](./META_ADS_INSIGHTS.md) — the validated reporting model.
- [`META_ADS_POLICY.md`](./META_ADS_POLICY.md) — risk, approval, budget guardrails, money.
- [`META_ADS_SECURITY.md`](./META_ADS_SECURITY.md) — SSRF, secrets, tenant/account isolation.
- [`META_ADS_VERIFICATION.md`](./META_ADS_VERIFICATION.md) — read-after-write verification.
- [`PHASE_11.md`](./PHASE_11.md) — the phase report.
- [`REFERENCE_PROVIDER_CONTRACT.md`](./REFERENCE_PROVIDER_CONTRACT.md) — the frozen golden pipeline.
