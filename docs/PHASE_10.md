# Phase 10 — SEO Intelligence Provider

Phase 10 adds Super MCP's first **composite** vertical: an SEO intelligence domain
that aggregates multiple data sources (website, Search Console, PageSpeed) behind
the **one** universal execution pipeline, with **no bypass**.

## Providers implemented

- **`seo-website`** — public website analysis (HTML/robots/sitemap/structured
  data/links) via an SSRF-safe, domain-bound fetcher. No credential.
- **`google-search-console`** — OAuth/API (shape B), reusing the generic OAuth
  `ConnectionManager` + `CredentialVault` + property resolver + validated reporting.
- **`pagespeed`** — PageSpeed Insights (API-key provider config), CWV normalization.

## Tools (15, all on the shared registry)

`seo.website.audit`, `seo.website.health`, `seo.page.analyze`, `seo.technical.check`,
`seo.meta.check`, `seo.indexation.check`, `seo.sitemap.check`, `seo.robots.check`,
`seo.structured-data.check`, `seo.internal-links.check`, `seo.performance.check`,
`seo.search-console.queries`, `seo.search-console.pages`,
`seo.search-console.performance`, `seo.action.plan`.

All are `READ`/`LOW`; **no mutation tools** (Phase 10 is the intelligence/read/plan
layer).

## External APIs

- Google Search Console API — `sites.list` + `searchAnalytics.query`
  (`https://searchconsole.googleapis.com/webmasters/v3/...`), scope
  `https://www.googleapis.com/auth/webmasters.readonly`.
- PageSpeed Insights API v5 — `runPagespeed`
  (`https://www.googleapis.com/pagespeedonline/v5/runPagespeed`), API key.

## Data sources + finding model

Sources: `WEBSITE_HTML`, `ROBOTS_TXT`, `SITEMAP_XML`, `GOOGLE_SEARCH_CONSOLE`,
`PAGESPEED` — every result carries source + freshness. Findings carry
`findingId, websiteId, category, severity, title, description, evidence[],
affectedResource, confidence, recommendation, actionAvailable, requiresApproval,
reversible, verificationMethod, sources[], detectedAt`.

## SEO Health Score

Deterministic model `v1.0.0` (12 weighted factors summing to 100; UNKNOWN excluded).
Documented in [`SEO_POLICY.md`](./SEO_POLICY.md). Determinism is tested.

## Security controls

- SSRF: per-hop revalidation (scheme + DNS + private/loopback/link-local/
  metadata), manual redirects, byte/redirect/timeout caps, content-type checks.
- Domain binding: targets + redirects confined to the selected website.
- Tenant isolation: RLS-backed website resolver (cross-tenant → `NOT_FOUND`);
  tenant-keyed cache (org A never sees org B's cached result).
- Property isolation: AI-supplied property validated against the connection's set.
- Secrets: OAuth tokens envelope-encrypted; PageSpeed key is provider config; never
  logged/exposed.
- No generic fetch, no unrestricted crawler, no fabricated metrics.

## Permissions (§37)

`seo.website.read`, `seo.audit.read`, `seo.page.read`, `seo.technical.read`,
`seo.meta.read`, `seo.indexation.read`, `seo.sitemap.read`, `seo.robots.read`,
`seo.structured_data.read`, `seo.internal_links.read`, `seo.performance.read`,
`seo.search_console.read`, `seo.action.plan`, `seo.connect`. No `seo.admin`.

## Scopes (§38)

Search Console connection scope: `https://www.googleapis.com/auth/webmasters.readonly`.
Missing → `SCOPE_REQUIRED`; missing connection → `CONNECTION_REQUIRED`.

## Database

**No new migration.** Reuses `websites` (RLS) for domain binding + tenant
isolation, and the existing `connections` + `credential_references` +
`oauth_pending_authorizations` tables for Search Console OAuth. Search Console
properties are stored in `connection.account` JSONB. The SEO cache is in-memory
(tenant-keyed); a persistent RLS-backed cache table is a documented future option.

## Tests

- `@super-mcp/seo` — **58** tests: UNIT (url, cache, parsers, scoring, engine),
  SECURITY (SSRF/domain-binding fetcher), CONTRACT (Search Console, PageSpeed via
  injected transports — FIXTURE/MOCK, not live), and an end-to-end suite through the
  real `ToolExecutor` (audit, domain-binding `TARGET_NOT_ALLOWED`, action.plan,
  Search Console queries, `CONNECTION_REQUIRED`, `SCOPE_REQUIRED`, `REQUIRES_INPUT`,
  cross-tenant `NOT_FOUND`, `PROVIDER_UNAVAILABLE`, indexation split).
- Gateway — **4** Search Console endpoint tests (callback, validation, auth gates).
- Full monorepo suite green (`pnpm -r build/lint/test`).

## Live integrations

- **LIVE**: none run in CI (no live Google credentials). The gateway reports
  **"LIVE SEARCH CONSOLE CREDENTIALS NOT CONFIGURED"** and does not fake success.
- **CONTRACT/FIXTURE/MOCK**: Search Console + PageSpeed via injected transports;
  parsers/scoring via controlled fixtures. None are labeled as live.

## Limitations (genuine)

- Observed Google indexation is `UNKNOWN` unless a Search Console lookup supplies
  it (not wired into `indexation.check` in Phase 10).
- `internal-links.check` is single-page (no bounded crawl yet).
- Structured-data `SEARCH_ENGINE_ELIGIBILITY` is not evaluated (only `VALID_SCHEMA`).
- No SEO mutation tools yet (by design).

## Blockers

None.

## Reference contract

Compliant with [`REFERENCE_PROVIDER_CONTRACT.md`](./REFERENCE_PROVIDER_CONTRACT.md):
Provider → Connection → Registry → Authorization → Policy → Approval → Execute →
Verify → Audit (approval/verify non-applicable for read-only tools).
