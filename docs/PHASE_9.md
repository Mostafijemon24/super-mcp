# Phase 9 — Google Ads OAuth/API Provider

Phase 9 delivers Super MCP's **first OAuth/API-native provider**. The goal was
not "make Google Ads work" but to fit Google Ads into the **universal execution
model with no bypass**.

## Acceptance criterion (met)

> The most important acceptance criterion is **not** "Google Ads works" — it is
> "Google Ads was fitted into Super MCP's universal execution model **without any
> bypass**."

Every Google Ads tool is registered into the **shared** `ToolRegistry` and runs
through the **single** `ToolExecutor` pipeline used by WordPress. There is no
private execution path, no second auth/connection/authorization/policy/audit
system, and no copy of the WordPress connector architecture.

## What was built

- **`@super-mcp/google-ads`** package: `api-version`, `scopes`, `errors`,
  `client`, `customer-resolver`, `reporting`, `budget`, `provider`, `service`,
  `tools`.
- **OAuth/PKCE** via the shared `OAuthConnectionProvider`
  (`GoogleAdsOAuthProvider`) — least-privilege scope, offline access, encrypted
  tokens, developer token as provider config.
- **`GoogleAdsClient`** — the only HTTP surface: SSRF-locked to
  `googleads.googleapis.com`, centrally versioned (v25 pinned, v22–v25 accepted),
  request-id capture, error normalization.
- **`GoogleAdsCustomerResolver`** — accessible-customer discovery, MCC hierarchy,
  deterministic target resolution (`REQUIRES_INPUT` on ambiguity, `NOT_FOUND` on
  inaccessible), login-customer-id resolution.
- **Validated reporting** — allowlisted resources/fields/date ranges; no raw GAQL.
- **Budget guardrails** — micros math + env-overridable risk thresholds feeding
  policy/approval; `+$50→$500` (+900%) ⇒ HIGH; extreme ⇒ BLOCKED needing explicit
  confirmation.
- **14 tools** — 11 reads, 1 plan, 2 HIGH-risk approval-gated + verified mutations.
- **Foundation additions**: `googleads.*` permissions; migration
  `0003_oauth_connections.sql` (one new table, reuses `connections` +
  `credential_references`); `PgConnectionStore` + `PgPendingAuthorizationStore`;
  `ConnectionManager.updateAccount`; `Errors.forbidden` / `Errors.rateLimited`.
- **Gateway wiring**: `buildBaseGateway`, `buildGoogleAdsVertical` (registers onto
  the shared registry/executor), and the minimal connect/list/select/disconnect
  endpoints.

## Testing

Layered per the spec — UNIT / CONTRACT / INTEGRATION / LIVE:

- 53 package tests in `@super-mcp/google-ads` (api-version, errors, reporting,
  budget, customer-resolver, client, end-to-end).
- The **lying-provider** test proves `VERIFICATION_FAILED` when the API reports
  success but state is unchanged.
- Budget safety (`+900%` HIGH; `+5000%` BLOCKED needs `confirmLargeChange`),
  deterministic customer selection (`REQUIRES_INPUT`), scope enforcement
  (`SCOPE_REQUIRED`), cross-tenant IDOR (`NOT_FOUND`), and connection-required
  are all covered.
- **DB isolation** against real Postgres
  (`packages/database/src/oauth-connections.db.test.ts`): round-trip, tenant
  isolation, hierarchy persistence, single-use pending authorization.
- **Gateway** supertest (`apps/mcp-gateway/src/google-ads.test.ts`): OAuth
  callback, input validation, and the auth gate on the authenticated endpoints.

No test depends on a real paid Google account, and no live success is faked.

## Live credentials

When `GOOGLE_ADS_DEVELOPER_TOKEN` / `GOOGLE_OAUTH_CLIENT_ID` (and DB/encryption)
are absent, the vertical reports **"LIVE GOOGLE ADS CREDENTIALS NOT
CONFIGURED"** and is not mounted. It never fabricates a live result.

## Quality gate

`pnpm -r build`, `pnpm -r lint`, and `pnpm -r test` all pass across the monorepo.

## Documentation

- [`GOOGLE_ADS.md`](./GOOGLE_ADS.md), [`GOOGLE_ADS_AUTH.md`](./GOOGLE_ADS_AUTH.md),
  [`GOOGLE_ADS_ACCOUNTS.md`](./GOOGLE_ADS_ACCOUNTS.md),
  [`GOOGLE_ADS_TOOLS.md`](./GOOGLE_ADS_TOOLS.md),
  [`GOOGLE_ADS_SECURITY.md`](./GOOGLE_ADS_SECURITY.md),
  [`GOOGLE_ADS_POLICY.md`](./GOOGLE_ADS_POLICY.md),
  [`GOOGLE_ADS_VERIFICATION.md`](./GOOGLE_ADS_VERIFICATION.md).
