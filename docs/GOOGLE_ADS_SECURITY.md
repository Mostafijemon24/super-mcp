# Google Ads — Security Model

Google Ads inherits Super MCP's security foundation (RLS tenant isolation,
envelope-encrypted credentials, the frozen execution pipeline). This document
covers the provider-specific controls.

## SSRF — fixed allowlisted host

`GoogleAdsClient` is the **only** HTTP surface for Google Ads. There is **no**
generic `request(url)` and no AI-controlled URL.

- Every request is built against `GOOGLE_ADS_API_HOST`
  (`https://googleads.googleapis.com`) + the pinned API version.
- The default fetch transport runs through `assertSafeUrl(url, { allowHosts:
  ["googleads.googleapis.com"] })` and uses `redirect: "error"` (no following
  redirects to attacker-controlled hosts) with a response byte cap.
- OAuth token/revocation calls target the fixed Google OAuth endpoints only.

## Secret handling

- **Developer token**: provider config (`GOOGLE_ADS_DEVELOPER_TOKEN`); sent as a
  header; never logged, never exposed to AI/frontend. Client construction fails
  without it.
- **Access/refresh tokens**: encrypted at rest (`CredentialVault`,
  AES-256-GCM, AAD = `org:ref`). Refresh tokens never leave the owner DB; access
  tokens are never plaintext; neither appears in URLs or logs.
- **Error normalization** (`errors.ts`) deliberately strips payloads, keeping
  only `{category, status, googleRequestId}` so codes/tokens cannot leak via
  error surfaces.

## Tenant isolation & IDOR

- `PgConnectionStore` filters **every** query by `organization_id` (explicit
  predicate), mirroring `DbConnectionChecker`. PostgreSQL RLS on the `connections`
  and `oauth_pending_authorizations` tables backs it (owner role bypasses only
  for controlled admin ops).
- A connection id belonging to org A returns `undefined` for org B (proved by
  `packages/database/src/oauth-connections.db.test.ts`).
- AI-supplied `customerId` is validated against the **connection's** accessible
  hierarchy. Inaccessible ids → `NOT_FOUND`, with **no** cross-tenant existence
  leak (the end-to-end suite includes a cross-tenant IDOR → `NOT_FOUND` case).

## Least privilege

- Single OAuth scope: `https://www.googleapis.com/auth/adwords`.
- Granular RBAC permissions (`googleads.*.read/.plan/.write/.connect`); no
  blanket admin permission.
- Connection scopes gate tool access independently; missing → `SCOPE_REQUIRED`.

## Rate limiting & quota

- The gateway's existing `FixedWindowRateLimiter` / `FailureThrottle` protect the
  connection endpoints.
- Google quota / `RESOURCE_EXHAUSTED` responses normalize to `RATE_LIMITED`;
  `request-id` is captured from every response for correlation.

## Pinned API version

`api-version.ts` validates `GOOGLE_ADS_API_VERSION` against the supported set and
**fails fast** rather than calling an obsolete/sunset endpoint.
