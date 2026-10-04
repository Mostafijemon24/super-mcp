# Phase 11 — Meta Ads Provider

Phase 11 adds Super MCP's **second financial advertising provider**, proving the
universal pipeline generalizes across a third fundamentally-different OAuth/API
workload (WordPress connector → Google Ads → Meta Ads) with **no bypass**.

## Meta API Version

Pinned to **v26.0** (Graph + Marketing API), centralized in
`packages/meta-ads/src/api-version.ts`. Overridable via `META_API_VERSION`,
validated against the supported set `[v26.0, v25.0, v24.0]`.

## Official API Assumptions Verified (Oct 2026)

- Current Graph/Marketing API major is **v26.0** (released Jul 29, 2026); v25.0 is
  supported until Jul 29, 2028; v23.0 and earlier Marketing API are sunset.
- **Token model**: Facebook Login issues a short-lived token exchanged for a
  **long-lived (~60 day) token**; Meta has **no refresh tokens** (unlike Google).
- **Permissions**: `public_profile`, `business_management`, `ads_read`,
  `ads_management` (least privilege).
- **Hierarchy**: Business Portfolio → Ad Account (`act_…`) → Campaign → Ad Set → Ad.
- **Budgets**: integer **currency minor units** as strings; live at campaign (CBO)
  or ad-set level.
- **Insights**: `GET /{object}/insights` with level/fields/date_preset|time_range/
  breakdowns/filtering/limit; cursor pagination; metrics depend on attribution.
- **Errors**: `{error:{message,type,code,error_subcode,fbtrace_id}}`; code 190 =
  token, 200/10/3 = permission, 4/17/32/613 = rate-limit, 100 = invalid param.
- **Rate limits**: `x-app-usage` / `x-business-use-case-usage` / `x-ad-account-usage`.

## Provider

`MetaAdsProvider` (ProviderDefinition) + `MetaMarketingClient` (SSRF-locked,
cursor-paginated, typed methods — no generic request). Registered on the shared
`ProviderRegistry`.

## Authentication

`MetaOAuthProvider` extends the generic `OAuthConnectionProvider`, modeling Meta's
long-lived token lifecycle: `exchangeCode` upgrades to long-lived; `refresh`
re-extends while valid, else `REAUTH_REQUIRED`. No invented refresh-token
semantics. Tokens encrypted in the `CredentialVault`.

## Businesses & Ad Accounts

`MetaBusinessResolver` + `MetaAdAccountResolver` — deterministic, IDOR-safe,
`REQUIRES_INPUT` on ambiguity, `NOT_FOUND` on inaccessible targets, never silently
selected. Discovered assets persisted in `connection.account` JSONB.

## Tools (16)

`metaads.connection.test`, `metaads.businesses.list`, `metaads.accounts.list`,
`metaads.account.get`, `metaads.campaigns.list`, `metaads.campaign.get`,
`metaads.adsets.list`, `metaads.adset.get`, `metaads.ads.list`, `metaads.ad.get`,
`metaads.insights.query`, `metaads.campaign.plan`, `metaads.campaign.update`,
`metaads.adset.update`, `metaads.budget.update`, `metaads.mutation.verify`.

## Insights

Supported metrics: `spend, impressions, reach, clicks, ctr, cpc, cpm, frequency,
actions, conversions, cost_per_action, action_values, purchase_roas`.
Breakdowns: `age, gender, country, region, publisher_platform, platform_position,
device_platform, impression_device`. Date presets incl. `CUSTOM` (never altered).

## Mutations

Exactly: campaign `status` (ACTIVE/PAUSED), ad set `status` (ACTIVE/PAUSED), and a
daily budget (campaign CBO or ad set). Narrow surface; unsupported fields →
`CAPABILITY_NOT_SUPPORTED`. No raw mutation payloads.

## Financial Safety

Integer minor units only (`currency.ts`, currency-aware offsets; decimal-string
scaling — no float). Budget ownership resolved before mutation. Guardrails on the
shared `@super-mcp/core` financial policy: NORMAL/ELEVATED/HIGH/BLOCKED; +900% =
HIGH (approval), +5000% = BLOCKED (approval + explicit confirmation).

## Policy / Approval

Shared `DefaultPolicyEngine`; HIGH-risk mutations require approval; deny wins; AI
cannot self-approve. Read-before-write on every mutation.

## Verification

Independent read-after-write via the executor `verify` hook. Lying-provider test
passes (`VERIFICATION_FAILED`, never success). `PENDING_VERIFICATION` reserved for
eventual consistency; never reported as VERIFIED prematurely.

## Permissions

`metaads.business.read`, `metaads.account.read`, `metaads.campaign.read`,
`metaads.adset.read`, `metaads.ad.read`, `metaads.insights.read`,
`metaads.campaign.plan`, `metaads.campaign.write`, `metaads.adset.write`,
`metaads.budget.write`, `metaads.connect`. No `metaads.admin`.

## Provider Capabilities (connection scopes)

`metaads.business.read`, `metaads.account.read`, `metaads.campaign.read`,
`metaads.adset.read`, `metaads.ad.read`, `metaads.insights.read`,
`metaads.campaign.write`, `metaads.adset.write`, `metaads.budget.write`.
Missing scope → `SCOPE_REQUIRED` (no silent downgrade).

## Database

**No new migration.** Reuses `connections` + `credential_references` +
`oauth_pending_authorizations`. Business/ad-account context + selection stored in
`connection.account` JSONB.

## Security

SSRF host-lock to `graph.facebook.com`; no generic fetch/graph tool; secrets
encrypted + never logged; tenant isolation (cross-tenant → `NOT_FOUND`, no provider
call); account/IDOR isolation via `account_id` validation; rate-limit capture +
hard pagination caps; integer money math.

## Tests

- `@super-mcp/meta-ads` — **67** tests:
  - UNIT: api-version (6), currency/money (8), budget policy (5), errors (8),
    insights (8), resolvers (9).
  - CONTRACT: client via injected transport (7) — FIXTURE/MOCK, not live.
  - E2E (through the real `ToolExecutor`, 16): campaign reads, insights + context,
    approval gate, verified pause, **lying-provider → VERIFICATION_FAILED**,
    **+900% budget (HIGH)**, **+5000% budget (BLOCKED + confirm)**, scope required,
    read-only plan, **duplicate-name → REQUIRES_INPUT**, multi-account
    REQUIRES_INPUT, explicit account resolution, NOT_FOUND out-of-set,
    **cross-tenant IDOR → NOT_FOUND (no provider call)**, account-isolation NOT_FOUND,
    CONNECTION_REQUIRED.
- Gateway — **4** Meta endpoint tests (callback, validation, auth gates).
- Full monorepo suite green (`pnpm -r build/lint/test`).

## Live Validation

- **LIVE**: none run (no live Meta credentials). The gateway reports **"LIVE META
  ADS CREDENTIALS NOT CONFIGURED"** and does not fake success.
- **INTEGRATION**: tenant/RLS isolation covered by the provider-agnostic Postgres
  connections test; Meta-specific isolation covered at the executor/e2e level.
- **CONTRACT / FIXTURE / MOCK**: Meta client + full e2e via injected transports.

## Runtime Smoke

Gateway boots cleanly; with no Meta credentials it logs **"LIVE META ADS
CREDENTIALS NOT CONFIGURED"**; with `DATABASE_URL + MASTER_ENCRYPTION_KEY +
META_APP_ID + META_APP_SECRET` the Meta vertical registers its tools + provider on
the shared executor. Nothing faked.

## Known Limitations (genuine)

- Mutation surface is intentionally narrow: status (campaign/ad set) + daily budget.
  No campaign/ad-set/ad creation, audience/creative/placements, or lifetime-budget
  updates (`CAPABILITY_NOT_SUPPORTED`).
- `metaads.campaign.plan` is read-only and does not create.
- Verification uses a single immediate re-read (sufficient for status/budget);
  bounded eventual-consistency polling is reserved (`PENDING_VERIFICATION`).
- Business-scoped ad-account discovery uses `/me/adaccounts`; per-business
  `owned_ad_accounts`/`client_ad_accounts` edges are available on the client but
  not yet surfaced as a separate tool.

## Blockers

None.

## Reference Contract

Compliant with [`REFERENCE_PROVIDER_CONTRACT.md`](./REFERENCE_PROVIDER_CONTRACT.md):
Provider → Connection → Registry → Authorization → Policy → Approval → Execute →
Verify → Audit.
