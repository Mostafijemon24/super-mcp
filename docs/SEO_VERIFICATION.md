# SEO — Data-Source Transparency & Verification

## Data-source transparency (§29)

Every SEO result identifies its source. `DataSource` carries:

- `type`: `WEBSITE_HTML` | `ROBOTS_TXT` | `SITEMAP_XML` | `GOOGLE_SEARCH_CONSOLE` | `PAGESPEED`
- `observedAt`: when the evidence was observed
- `cachedAt` + `stale`: set when the value came from cache / is past its TTL (§42, §43)
- `providerVersion`: e.g. the Lighthouse version for PageSpeed

A finding may cite multiple sources. Cached data is always marked; yesterday's
Search Console data is never silently presented as current (§43).

## Conflicting data is never flattened (§30)

Technical vs observed indexation are kept **separate**:

```
Technical indexability:  PASS      (from WEBSITE_HTML: no noindex, 2xx)
Observed Google indexation: NOT_INDEXED | UNKNOWN   (from GOOGLE_SEARCH_CONSOLE)
```

The engine never claims "Google has indexed this page" from HTML inspection alone
(§17). Structured data similarly separates `VALID_SCHEMA` from
`SEARCH_ENGINE_ELIGIBILITY` (§20) — the latter is `UNKNOWN` in Phase 10.

## Evidence-backed findings (§9)

Every finding carries `evidence[]` (with `observed`/`expected` and a `source`), a
`confidence` (0..1), and a deterministic `findingId` (stable for the same input).
The AI layer cannot invent findings — they are produced only by the engine from
collected evidence.

## Verification today vs. future (§52)

Phase 10 is read-only, so there is no mutation to verify. But the architecture is
prepared: every planned action declares a concrete `verificationStrategy`, e.g.:

- meta update → "Re-fetch HTML and verify the exact meta description."
- robots update → "Re-fetch robots.txt and parse the rule."
- sitemap change → "Re-fetch the sitemap and validate XML."
- structured data → "Re-fetch the page and validate JSON-LD."

When SEO mutation tools are implemented, they will set `supportsVerification` and
provide a `verify` hook that independently re-reads live state (the same
read-after-write pattern proven by the WordPress and Google Ads verticals) — a 200
response is never accepted as proof.
