import { env } from "@super-mcp/core";

/**
 * Meta Graph / Marketing API version pinning (§7).
 *
 * Centralized here so the version is NOT hardcoded across many files. Verified
 * against the official changelog at implementation time (Oct 2026):
 *   - v26.0 — released Jul 29, 2026 (latest)            ← DEFAULT
 *   - v25.0 — released Feb 18, 2026, available until Jul 29, 2028
 *   - v24.0 — released Oct 8, 2025 (Marketing API sunsets Oct 6, 2026)
 * v23.0 and earlier Marketing API versions are already sunset.
 *
 * Why v26.0: it is the current GA version for both the Graph API and the
 * Marketing API, giving the longest support runway and the fewest pending field
 * deprecations. The version is overridable via `META_API_VERSION` for a
 * controlled upgrade, validated against the supported set at construction.
 *
 * Deprecation policy: Meta ships a new major roughly every ~4 months and sunsets
 * majors ~2 years after release. Upgrades are performed by (1) bumping
 * DEFAULT_API_VERSION / SUPPORTED_API_VERSIONS here, (2) reviewing the changelog
 * for the campaign/adset/budget/insights fields we use, (3) re-running contract
 * tests.
 */

/** The default pinned version. */
export const DEFAULT_API_VERSION = "v26.0";

/** Versions currently accepted by this implementation (newest first). */
export const SUPPORTED_API_VERSIONS = ["v26.0", "v25.0", "v24.0"] as const;

/** The fixed, allowlisted Graph API host. No other host may be contacted (§48). */
export const META_GRAPH_API_HOST = "https://graph.facebook.com";

/**
 * OAuth scopes required by the Meta Ads provider (§33). Least privilege:
 *   - public_profile      — identify the connected user (granted implicitly)
 *   - business_management — discover Business Portfolios / assets
 *   - ads_read            — read ad accounts, campaigns, ad sets, ads, insights
 *   - ads_management      — create/update campaigns, ad sets, budgets (mutation)
 * A read-only connection omits `ads_management`.
 */
export const META_OAUTH_SCOPES = {
  PUBLIC_PROFILE: "public_profile",
  BUSINESS_MANAGEMENT: "business_management",
  ADS_READ: "ads_read",
  ADS_MANAGEMENT: "ads_management",
} as const;

export const META_FULL_OAUTH_SCOPES: readonly string[] = [
  META_OAUTH_SCOPES.PUBLIC_PROFILE,
  META_OAUTH_SCOPES.BUSINESS_MANAGEMENT,
  META_OAUTH_SCOPES.ADS_READ,
  META_OAUTH_SCOPES.ADS_MANAGEMENT,
];

export const META_READONLY_OAUTH_SCOPES: readonly string[] = [
  META_OAUTH_SCOPES.PUBLIC_PROFILE,
  META_OAUTH_SCOPES.BUSINESS_MANAGEMENT,
  META_OAUTH_SCOPES.ADS_READ,
];

/**
 * Facebook Login (OAuth 2.0) endpoints. The authorization dialog is versioned;
 * the token endpoint lives under the Graph API host. These are the only identity
 * hosts the provider contacts.
 */
export function metaOAuthEndpoints(version: string): {
  authorizationEndpoint: string;
  tokenEndpoint: string;
} {
  return {
    authorizationEndpoint: `https://www.facebook.com/${version}/dialog/oauth`,
    tokenEndpoint: `${META_GRAPH_API_HOST}/${version}/oauth/access_token`,
  };
}

const VERSION_RE = /^v\d+\.\d+$/u;

/**
 * Resolve + validate the configured API version. Throws if it is malformed or not
 * in the supported set (fail fast rather than call an unsupported endpoint).
 */
export function resolveApiVersion(explicit?: string): string {
  const version = explicit ?? env.optional("META_API_VERSION") ?? DEFAULT_API_VERSION;
  if (!VERSION_RE.test(version)) {
    throw new Error(`Invalid META_API_VERSION '${version}' (expected e.g. 'v26.0')`);
  }
  if (!(SUPPORTED_API_VERSIONS as readonly string[]).includes(version)) {
    throw new Error(
      `Unsupported Meta API version '${version}'. Supported: ${SUPPORTED_API_VERSIONS.join(", ")}`,
    );
  }
  return version;
}

export function isSupportedApiVersion(version: string): boolean {
  return (SUPPORTED_API_VERSIONS as readonly string[]).includes(version);
}
