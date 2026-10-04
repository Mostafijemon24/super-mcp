# SEO — Google Search Console

Search Console is an OAuth/API provider (shape B) that **reuses** the generic
OAuth infrastructure — it does not create a second Google auth system (§23, §46).

## OAuth

- **Flow**: authorization code + PKCE via `SearchConsoleOAuthProvider` (extends the
  shared `OAuthConnectionProvider`).
- **Scope** (least privilege): `https://www.googleapis.com/auth/webmasters.readonly`
  — read-only, since Phase 10 has no Search Console mutations.
- **Extra params**: `access_type=offline`, `prompt=consent`, `include_granted_scopes=true`.
- **Tokens**: encrypted at rest in the `CredentialVault`; refresh tokens never
  leave the owner DB; never logged; never in URLs.
- A Search Console connection is **distinct** from a Google Ads connection even for
  the same Google identity (§24). A Google Ads credential is never silently reused.

## Connection endpoints (minimal)

| Method | Path | Auth |
| --- | --- | --- |
| POST | `/connections/google-search-console/begin` | yes |
| GET | `/connections/google-search-console/callback` | no (single-use state) |
| GET | `/connections/google-search-console` | yes |
| POST | `/connections/google-search-console/:id/select` | yes |
| POST | `/connections/google-search-console/:id/disconnect` | yes |

## Property resolution (§25, §50)

`SearchConsolePropertyResolver` resolves deterministically from the connection's
accessible properties (`sites.list`):

| Situation | Behavior |
| --- | --- |
| `propertyUrl` supplied | Validate against accessible set. Unknown → `NOT_FOUND`. |
| A property was selected | Use it. |
| Exactly one accessible | Use it. |
| Multiple, none selected | `REQUIRES_INPUT` with options. **Never auto-pick.** |
| None accessible | `NOT_FOUND`. |

Property types are classified as `DOMAIN` (`sc-domain:…`) or `URL_PREFIX`. A
requested property is always validated against **this connection's** accessible
set — IDOR-safe, no cross-tenant existence leak.

## Reporting (§26–§28)

The query model is validated — never arbitrary Search Console execution:

- `startDate`/`endDate` must be `YYYY-MM-DD`, `start ≤ end`, range ≤ 480 days.
  The requested range is **never silently altered** (§28).
- `dimensions` are allowlisted: `query`, `page`, `country`, `device`, `date`,
  `searchAppearance` (max 4). Unknown dimensions are rejected.
- `rowLimit` ≤ 25,000 with pagination (`startRow`).
- `seo.search-console.queries` fixes the dimension to `query`;
  `seo.search-console.pages` to `page`; `seo.search-console.performance` accepts a
  validated subset + returns aggregate totals.

Rows are normalized to `{ clicks, impressions, ctr, position, <dimensions> }`.
Errors are normalized to the AppError taxonomy (§47): 401 → `CONNECTION_REVOKED`,
403 → `FORBIDDEN`, 404 → `NOT_FOUND`, 429 → `RATE_LIMITED`, 5xx →
`PROVIDER_UNAVAILABLE`, other 4xx → `VALIDATION`.

## Live credentials (§57)

When Search Console is not configured, the gateway logs **"LIVE SEARCH CONSOLE
CREDENTIALS NOT CONFIGURED"** and the SC tools/endpoints are not mounted. Contract
tests use an injected transport; nothing is faked as live.
