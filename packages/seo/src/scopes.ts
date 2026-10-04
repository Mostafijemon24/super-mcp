/**
 * SEO provider identifiers, OAuth scopes, and connection scopes (§5, §23, §38).
 *
 * SEO is a composite domain: it aggregates several independent providers behind
 * the same universal pipeline. Each provider has its own id + (where applicable)
 * OAuth scope. Google providers REUSE the generic OAuth infrastructure but keep
 * their API clients separate (§46 — no "GoogleMegaProvider").
 */

/** Public website HTML/robots/sitemap analysis — no external credential. */
export const SEO_WEBSITE_PROVIDER_ID = "seo-website";

/** Google Search Console (OAuth, shape B). Distinct from Google Ads (§24). */
export const SEARCH_CONSOLE_PROVIDER_ID = "google-search-console";

/** PageSpeed Insights (API-key provider config, not a tenant credential). */
export const PAGESPEED_PROVIDER_ID = "pagespeed";

/**
 * Least-privilege Search Console OAuth scope (§23). Read-only: we never request
 * `webmasters` (read-write) in Phase 10 since there are no SC mutations.
 */
export const SEARCH_CONSOLE_OAUTH_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

/** Google OAuth 2.0 endpoints (shared by all Google providers via generic infra). */
export const GOOGLE_OAUTH = {
  AUTHORIZATION_ENDPOINT: "https://accounts.google.com/o/oauth2/v2/auth",
  TOKEN_ENDPOINT: "https://oauth2.googleapis.com/token",
  REVOCATION_ENDPOINT: "https://oauth2.googleapis.com/revoke",
} as const;

/** Fixed, allowlisted API hosts. No other host may ever be contacted. */
export const SEARCH_CONSOLE_API_HOST = "https://searchconsole.googleapis.com";
export const PAGESPEED_API_HOST = "https://www.googleapis.com";

/**
 * Connection-level scopes (distinct from RBAC permissions, §38). These describe
 * what a connection is allowed to provide; missing → SCOPE_REQUIRED.
 */
export const SEO_CONNECTION_SCOPES = {
  SEARCH_CONSOLE_READ: SEARCH_CONSOLE_OAUTH_SCOPE,
} as const;
