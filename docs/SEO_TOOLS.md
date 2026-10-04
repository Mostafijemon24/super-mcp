# SEO — Tool Catalog

15 granular tools (§11, §59), all registered into the **shared** `ToolRegistry`
and executed through the **one** `ToolExecutor`. There is no `seo.do_everything`
and no generic `seo.fetch(url)`. Phase 10 is **read/analysis/planning only** — no
mutation tools, so none set `requiresApproval`/`supportsVerification`.

## Website / analysis (provider `seo-website`, `READ`)

| Tool | Permission | Purpose |
| --- | --- | --- |
| `seo.website.audit` | `seo.audit.read` | Collect HTML/robots/sitemap, analyze, return findings + score |
| `seo.website.health` | `seo.website.read` | Structured health; unavailable checks → `UNKNOWN` (never fake PASS) |
| `seo.page.analyze` | `seo.page.read` | Analyze one page (domain-bound; no arbitrary scanning) |
| `seo.technical.check` | `seo.technical.read` | Status, HTTPS, canonical, robots meta, X-Robots-Tag, indexability |
| `seo.meta.check` | `seo.meta.read` | Title/description/canonical/robots + OG/Twitter |
| `seo.indexation.check` | `seo.indexation.read` | **Technical** indexability vs **observed** Google indexation (separate) |
| `seo.sitemap.check` | `seo.sitemap.read` | Fetch + validate sitemap (bounded: size/URL caps) |
| `seo.robots.check` | `seo.robots.read` | Parse robots.txt groups + sitemap references |
| `seo.structured-data.check` | `seo.structured_data.read` | JSON-LD; `VALID_SCHEMA` separate from `SEARCH_ENGINE_ELIGIBILITY` |
| `seo.internal-links.check` | `seo.internal_links.read` | Internal/external link signals (single-page heuristic) |

## Planning (provider `seo-website`, `LOW`)

| Tool | Permission | Purpose |
| --- | --- | --- |
| `seo.action.plan` | `seo.action.plan` | Turn findings into a **read-only** action plan. No changes made. |

## Performance (provider `pagespeed`, `READ`)

| Tool | Permission | Purpose |
| --- | --- | --- |
| `seo.performance.check` | `seo.performance.read` | Real Lighthouse/CrUX metrics. `PROVIDER_UNAVAILABLE` if PageSpeed not configured. |

## Search Console (provider `google-search-console`, `READ`, `requiresConnection`)

| Tool | Permission | Scope | Purpose |
| --- | --- | --- | --- |
| `seo.search-console.queries` | `seo.search_console.read` | `webmasters.readonly` | Top queries (clicks/impressions/CTR/position) |
| `seo.search-console.pages` | `seo.search_console.read` | `webmasters.readonly` | Top pages |
| `seo.search-console.performance` | `seo.search_console.read` | `webmasters.readonly` | Aggregate performance over a validated range |

## Permissions → roles (§37)

Granular `seo.*` permissions — no single `seo.admin`:

- **VIEWER/DEVELOPER**: the 12 `seo.*.read` permissions.
- **OPERATOR**: reads + `seo.action.plan`.
- **MANAGER**: reads + `seo.action.plan` + `seo.connect`.
- **OWNER/ADMIN**: all.

## Connection scopes (§38)

Search Console tools require the connection to hold the `webmasters.readonly`
OAuth scope. Missing scope → `SCOPE_REQUIRED`; missing connection →
`CONNECTION_REQUIRED`. No silent downgrade; no faked data.
