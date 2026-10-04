# SEO — Security Model

SEO fetches arbitrary-looking web content, so SSRF and target confusion are the
primary risks. SEO inherits the platform foundation (RLS tenant isolation,
envelope-encrypted credentials, the frozen pipeline) and adds SEO-specific
controls.

## SSRF (§15, §48)

There is **no** generic `seo.fetch(url)` tool. Every outbound request goes through
`SafeFetcher`, which on **every hop** (including redirects):

- validates the scheme (https by default; http only in dev/tests),
- resolves DNS and blocks loopback, private ranges (10/8, 172.16/12, 192.168/16),
  link-local (169.254/16 incl. the `169.254.169.254` cloud-metadata endpoint),
  CGNAT, IPv6 ULA/link-local, and IPv4-mapped equivalents (via `assertSafeUrl`),
- follows redirects **manually** and re-validates the destination — a public URL
  cannot 302 into a private network,
- enforces a byte cap, a redirect cap, a timeout, and (optionally) content-type.

## Domain binding (§14, §51)

Page/sitemap/performance targets must belong to the **selected website's** domain
(same host or a subdomain of the www-stripped host). An off-domain target →
`target_not_allowed` (`VALIDATION`). This blocks `analyze example.com → attacker.com`
through a manipulated URL (§64 scenario 5). Redirects are domain-bound too.

## Crawler / resource limits (§21, §40, §41, §58)

Phase 10 does not ship an open crawler. Where multi-resource fetches occur
(sitemaps in an audit), they are **bounded**: max sitemaps per audit, URL caps in
the sitemap parser, byte caps, timeouts, and redirect caps. `internal-links.check`
is a single-page heuristic (labeled as such) — not an unrestricted crawl. There is
no "crawl the entire internet" path.

## Secrets

- **Search Console tokens**: encrypted at rest (`CredentialVault`, AES-256-GCM,
  AAD = `org:ref`); refresh tokens never leave the owner DB; never logged.
- **PageSpeed API key**: provider configuration (`PAGESPEED_API_KEY`), sent only to
  the fixed Google host as a query param; never exposed to the AI host or logged.
- Error normalization avoids echoing raw provider payloads (§47).

## Tenant + property isolation (§49, §50, §61)

- **Websites**: resolved through a tenant-scoped resolver backed by the RLS
  `websites` table. A website from org B is invisible to org A → `NOT_FOUND`
  (tested in the e2e cross-tenant case).
- **Search Console properties**: validated against the specific connection's
  accessible set; no cross-tenant existence leak.
- **Cache**: `TenantCache` keys ALWAYS embed the organization id, so org A can
  never receive org B's cached SEO result (tested explicitly).

## No fabrication

No fake SEO metrics, no fake Search Console data, no silent property selection, no
cross-tenant access, no website mutation in the audit/analysis layer. Unavailable
checks return `UNKNOWN`; unavailable providers return typed errors.
