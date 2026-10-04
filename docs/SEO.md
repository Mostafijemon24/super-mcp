# SEO Intelligence Provider (Phase 10)

SEO is Super MCP's first **composite** vertical. Unlike WordPress (connector) or
Google Ads (a single OAuth API), SEO aggregates **multiple** independent data
sources behind the same universal pipeline:

```
WebsiteSEOProvider ─┐
SearchConsoleProvider ─┤
PageSpeedProvider ─┤→ SEOAnalysisEngine → ToolRegistry → ToolExecutor
                    │     → Policy → Approval → Execute → Verify → Audit
```

The acceptance goal is architectural: SEO sits inside the universal execution
model with **no bypass** — every SEO tool runs through the one shared
`ToolExecutor`, authorized, policy-checked, and audited like every other tool.

## First principle: separate the four responsibilities (§4)

```
COLLECT → ANALYZE → PLAN → (future) EXECUTE → VERIFY → AUDIT
```

- **Collect** (`WebsiteSEOProvider`, `SearchConsoleClient`, `PageSpeedClient`):
  fetch evidence. No analysis, no mutation.
- **Analyze** (`SEOAnalysisEngine`): turn evidence into findings + a deterministic
  score. Never invents findings; every finding carries its evidence + source.
- **Plan** (`seo.action.plan`): propose read-only actions with risk/approval/
  verification metadata. **No mutation happens in Phase 10.**
- **Execute/Verify/Audit**: reserved for future, approval-gated, independently
  verified SEO mutation tools.

## Package layout (`@super-mcp/seo`)

| File | Responsibility |
| --- | --- |
| `types.ts` | Normalized SEO DTOs + finding model + sources |
| `url.ts` | URL normalization + domain binding |
| `fetcher.ts` | SSRF-safe, domain-bound HTTP fetcher (per-hop redirect revalidation) |
| `parsers.ts` | HTML / robots.txt / sitemap / JSON-LD parsers (pure) |
| `cache.ts` | Tenant-isolated TTL cache |
| `website-provider.ts` | `WebsiteSEOProvider` (collection) |
| `scoring.ts` | Deterministic SEO Health Score |
| `engine.ts` | Finding generation + indexation split + action planning |
| `search-console.ts` | Search Console client + OAuth provider + property resolver + reporting |
| `pagespeed.ts` | PageSpeed client + provider + normalization |
| `service.ts` | `SeoService` orchestration |
| `tools.ts` | The 15 `ToolDefinition`s |

## Foundation reuse (no parallel systems)

- **Auth/principal/registry/executor/policy/audit**: the shared gateway + registry.
- **Websites**: the existing RLS-protected `websites` table via an injectable
  `WebsiteResolver` (DB-backed in the gateway). No second website model (§34).
- **OAuth/connections/vault**: Search Console reuses `ConnectionManager` +
  `CredentialVault` — the same subsystem as Google Ads, different provider id +
  scope (§46). No new DB migration was required.
- **SSRF**: `@super-mcp/security`'s `assertSafeUrl`, extended with per-hop
  revalidation + domain binding in the SEO fetcher.

## Related docs

- [`SEO_PROVIDERS.md`](./SEO_PROVIDERS.md) — the provider/capability model.
- [`SEO_TOOLS.md`](./SEO_TOOLS.md) — the 15 tools, permissions, scopes.
- [`SEO_SEARCH_CONSOLE.md`](./SEO_SEARCH_CONSOLE.md) — OAuth + property resolution.
- [`SEO_SECURITY.md`](./SEO_SECURITY.md) — SSRF, crawler limits, tenant/IDOR.
- [`SEO_POLICY.md`](./SEO_POLICY.md) — risk levels, approval, scoring model.
- [`SEO_VERIFICATION.md`](./SEO_VERIFICATION.md) — data-source transparency + future verification.
- [`PHASE_10.md`](./PHASE_10.md) — the phase report.
- [`REFERENCE_PROVIDER_CONTRACT.md`](./REFERENCE_PROVIDER_CONTRACT.md) — the frozen golden pipeline.
