import { env } from "@super-mcp/core";

/**
 * Google Ads API version pinning (§13).
 *
 * Centralized here so the version is NOT hardcoded across many files. As of the
 * implementation date (Oct 2026) the latest released major is v25 and the
 * supported majors are v22–v25 (v21 is sunset). The version is overridable via
 * `GOOGLE_ADS_API_VERSION` to allow a controlled upgrade without code changes,
 * but it is validated against the known-supported set at construction.
 *
 * Deprecation policy: Google releases a new major roughly monthly and sunsets
 * majors ~13 months after release. Upgrades are performed by (1) bumping
 * DEFAULT_API_VERSION / SUPPORTED_API_VERSIONS here, (2) reviewing the proto diff
 * for the mutation/field surface we use, (3) re-running the contract tests.
 */

/** The default pinned major version. */
export const DEFAULT_API_VERSION = "v25";

/** Majors currently accepted by this implementation (newest first). */
export const SUPPORTED_API_VERSIONS = ["v25", "v24", "v23", "v22"] as const;

/** The fixed, allowlisted Google Ads API host. No other host may be contacted. */
export const GOOGLE_ADS_API_HOST = "https://googleads.googleapis.com";

/** OAuth scope required by the Google Ads API (least privilege — §5). */
export const GOOGLE_ADS_OAUTH_SCOPE = "https://www.googleapis.com/auth/adwords";

/** Google OAuth 2.0 endpoints. */
export const GOOGLE_OAUTH = {
  AUTHORIZATION_ENDPOINT: "https://accounts.google.com/o/oauth2/v2/auth",
  TOKEN_ENDPOINT: "https://oauth2.googleapis.com/token",
  REVOCATION_ENDPOINT: "https://oauth2.googleapis.com/revoke",
} as const;

const VERSION_RE = /^v\d+$/;

/**
 * Resolve + validate the configured API version. Throws if it is malformed or
 * not in the supported set (fail fast rather than call an obsolete endpoint).
 */
export function resolveApiVersion(explicit?: string): string {
  const version = explicit ?? env.optional("GOOGLE_ADS_API_VERSION") ?? DEFAULT_API_VERSION;
  if (!VERSION_RE.test(version)) {
    throw new Error(`Invalid GOOGLE_ADS_API_VERSION '${version}' (expected e.g. 'v25')`);
  }
  if (!(SUPPORTED_API_VERSIONS as readonly string[]).includes(version)) {
    throw new Error(
      `Unsupported Google Ads API version '${version}'. Supported: ${SUPPORTED_API_VERSIONS.join(", ")}`,
    );
  }
  return version;
}

export function isSupportedApiVersion(version: string): boolean {
  return (SUPPORTED_API_VERSIONS as readonly string[]).includes(version);
}
