# Meta Ads — Security Model

Meta Ads performs financial mutations against external ad accounts, so target
confusion, SSRF, secret handling, and tenant/account isolation are the primary
risks. Meta inherits the platform foundation (RLS tenant isolation,
envelope-encrypted credentials, the frozen pipeline) and adds provider controls.

## HTTP / SSRF (§47, §48)

- There is **no** generic `metaads.fetch` / `metaads.graph.query` / arbitrary
  endpoint tool. Every call is a typed method on `MetaMarketingClient`.
- The client is **host-locked** to `graph.facebook.com` via `assertSafeUrl`
  (`allowHosts`). It cannot be pointed at another host; redirects are disabled
  (`redirect: "error"`); responses are byte-capped; requests are timeout-bounded.
- Node/account ids are regex-validated before any network call.

## Secrets (§49, §50)

- **Access tokens**: long-lived user tokens encrypted at rest (`CredentialVault`,
  AES-256-GCM, AAD = `org:ref`); sent only as an `Authorization: Bearer` header
  (never in a URL exposed to clients); never logged; never in audit records or
  error messages (central `redact`).
- **App id / secret**: provider configuration (`META_APP_ID` / `META_APP_SECRET`),
  used only for the long-lived token exchange; never a tenant credential; never
  exposed to MCP clients.
- Error normalization preserves only sanitized metadata (code/subcode/type/HTTP
  status/`fbtrace_id`) — never secret material.

## Tenant isolation (§51)

- Connections are fetched **scoped by organization**; org A cannot discover,
  list, query, mutate, or audit org B's businesses/accounts/campaigns. A
  cross-tenant connection id → `NOT_FOUND` with **no provider call** and no
  existence leak (tested).
- Generic DB-level RLS on the `connections` / `credential_references` tables is
  proven by the Phase 9 real-Postgres isolation test, which is provider-agnostic
  and therefore also covers Meta connections.

## Account isolation / IDOR (§52)

Even within one organization, a connection only operates on accounts in its own
accessible set. Every node (campaign/ad set/ad) is validated to belong to the
resolved ad account via its `account_id`; a mismatch → `NOT_FOUND` with no
mutation (tested). An ad-account id supplied by the AI is validated against the
accessible set, never trusted on format.

## Rate-limit awareness (§43)

The client captures `x-app-usage` / `x-business-use-case-usage` /
`x-ad-account-usage` headers. Collection endpoints are hard-capped
(`maxPages`/`maxItems`) so a single call can never run away; mutations are not
retried blindly; verification is a bounded re-read.

## No fabrication

No fake Meta metrics, no fake mutation success, no silent business/account
selection, no cross-tenant access, no float money math, no mutation without policy
+ approval, and a mutation response is never accepted as proof (see
[`META_ADS_VERIFICATION.md`](./META_ADS_VERIFICATION.md)).
