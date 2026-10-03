# Google Ads Provider (Phase 9)

Google Ads is Super MCP's **first OAuth/API-native provider**. Unlike WordPress
(a connector-based vertical with a PHP plugin, HMAC wire protocol, and remote
execution bridge), Google Ads talks directly to the official Google Ads REST API
over OAuth 2.0. There is **no** `connectors/google-ads`, no plugin, no HMAC
envelope, and no `request(url)` fetcher.

The whole point of Phase 9 is captured by its acceptance criterion:

> The most important acceptance criterion is **not** "Google Ads works" — it is
> "Google Ads was fitted into Super MCP's universal execution model **without any
> bypass**."

Every Google Ads tool routes through the same frozen `ToolExecutor` pipeline as
WordPress. No private execution path exists.

## Reference flow

```
OAuthConnectionProvider → Google Ads API → Customer/MCC resolution
  → ToolRegistry → Policy/Approval → mutation
  → read-after-write verification → Audit
```

This maps onto the **Connection Shape B (OAuth/API)** described in
[`REFERENCE_PROVIDER_CONTRACT.md`](./REFERENCE_PROVIDER_CONTRACT.md).

## Package layout

`packages/google-ads` (`@super-mcp/google-ads`):

| File | Responsibility |
| --- | --- |
| `api-version.ts` | Centralized API version pinning + host/scope/OAuth endpoints |
| `scopes.ts` | Connection scopes (`googleads.*`), provider id, OAuth scope set |
| `errors.ts` | Google error → `AppError` normalization (category-first) |
| `client.ts` | `GoogleAdsClient` — the *only* HTTP surface (SSRF-locked, versioned) |
| `customer-resolver.ts` | Accessible-customer discovery, MCC hierarchy, target resolution |
| `reporting.ts` | Validated report query model (no raw GAQL to AI) |
| `budget.ts` | Micros math + budget guardrail classification |
| `provider.ts` | `GoogleAdsOAuthProvider` + `ProviderDefinition` |
| `service.ts` | `GoogleAdsService` — orchestration used by tools |
| `tools.ts` | The 14 `ToolDefinition`s registered into the shared registry |

## Foundation reuse (no parallel systems)

Google Ads **reuses** the trusted foundation rather than duplicating it:

- **Auth/principal**: gateway `authMiddleware` + `PrincipalResolver`.
- **Connections**: `@super-mcp/connections` `ConnectionManager` + the existing
  `connections` and `credential_references` tables. Only one new table was added
  (`oauth_pending_authorizations`) for the PKCE/state handshake.
- **Credentials**: `CredentialVault` (AES-256-GCM envelope encryption) + owner DB.
- **Authorization**: `@super-mcp/authorization` permissions (new `googleads.*`).
- **Registry/executor**: the shared `ToolRegistry` + `ToolExecutor`.
- **Policy/approval/audit**: the existing PolicyEngine, approval gate, auditor.

## API version

Pinned to **v25** by default; v22–v25 accepted (v21 is sunset). Overridable via
`GOOGLE_ADS_API_VERSION`, validated at construction. See
[`GOOGLE_ADS_AUTH.md`](./GOOGLE_ADS_AUTH.md) and `api-version.ts`.

## Gateway endpoints (minimal UI)

Only connect/list/select/disconnect — no overbuild:

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/connections/google-ads/begin` | yes | Start OAuth (returns authorization URL) |
| GET | `/connections/google-ads/callback` | no (state) | Complete OAuth handshake |
| GET | `/connections/google-ads` | yes | List connections + selected customer |
| POST | `/connections/google-ads/:id/select` | yes | Select the target customer |
| POST | `/connections/google-ads/:id/disconnect` | yes | Revoke + delete the connection |

## Related docs

- [`GOOGLE_ADS_AUTH.md`](./GOOGLE_ADS_AUTH.md) — OAuth/PKCE, tokens, developer token.
- [`GOOGLE_ADS_ACCOUNTS.md`](./GOOGLE_ADS_ACCOUNTS.md) — customer/MCC resolution.
- [`GOOGLE_ADS_TOOLS.md`](./GOOGLE_ADS_TOOLS.md) — the 14 tools.
- [`GOOGLE_ADS_SECURITY.md`](./GOOGLE_ADS_SECURITY.md) — SSRF, secrets, IDOR.
- [`GOOGLE_ADS_POLICY.md`](./GOOGLE_ADS_POLICY.md) — budget guardrails + approval.
- [`GOOGLE_ADS_VERIFICATION.md`](./GOOGLE_ADS_VERIFICATION.md) — read-after-write.
- [`../PHASE_9.md`](./PHASE_9.md) — the phase report.
