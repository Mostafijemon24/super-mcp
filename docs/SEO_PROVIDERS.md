# SEO — Providers & Capability Model

SEO is not one API (§2). It is a **capability/provider** domain: several providers
contribute evidence, and the `SeoService` composes them centrally (§3, §35). The
analysis engine never mutates external systems and never calls providers directly
from the AI host — all externally-visible operations are tools on the shared
registry (§36).

## Providers

| Provider id | Shape | Credential | Enabled when | Capabilities |
| --- | --- | --- | --- | --- |
| `seo-website` | Public HTTP | none | `DATABASE_URL` set | website/page/robots/sitemap/structured-data/links analysis |
| `google-search-console` | OAuth (B) | OAuth refresh token | `GOOGLE_OAUTH_CLIENT_ID` + `MASTER_ENCRYPTION_KEY` | Search Console reporting |
| `pagespeed` | API key | PageSpeed API key | `PAGESPEED_API_KEY` | performance (Lighthouse/CrUX) |

Only providers that can be **genuinely supported** are registered (§5). When a
provider is not configured it is simply **absent** from the `ProviderRegistry`, so
its tools return a typed `PROVIDER_UNAVAILABLE` (or the service returns
`EXTERNAL_CREDENTIAL_REQUIRED` / `CONNECTION_REQUIRED`). **No results are faked.**

## Composition (§35)

`seo.website.audit` composes evidence from the website provider (HTML + robots +
sitemap) in one bounded orchestration. Search Console and PageSpeed are separate
tools today; the audit does not silently fan out to paid/credentialed providers.
Bounded orchestration (§58): the audit fetches one page + robots + up to 3
sitemaps — never an unbounded crawl.

## Website provider reuse (§34)

For WordPress sites, authenticated/site-mutating inspection reuses the existing
WordPress connection/provider — SEO does **not** create a `SEO WordPress
Connection`. The `seo-website` provider is strictly for **public** signals
(HTML/robots/sitemap) fetched through the SSRF-safe fetcher.

## Google infrastructure sharing (§46)

Search Console and Google Ads share the **generic** OAuth infrastructure
(`OAuthConnectionProvider`, `ConnectionManager`, `CredentialVault`) but keep
**separate API clients**:

```
Google OAuth infrastructure
  ├── Google Ads Provider  (GoogleAdsClient)
  └── Search Console Provider (SearchConsoleClient)
```

There is no `GoogleMegaProvider`. A Google Ads connection is **not** a Search
Console connection even for the same Google identity (§24).
