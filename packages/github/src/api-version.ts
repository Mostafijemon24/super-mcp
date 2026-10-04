import { env } from "@super-mcp/core";

/**
 * GitHub REST API version pinning (§9).
 *
 * GitHub versions its REST API by DATE and selects the version per-request via the
 * `X-GitHub-Api-Version` header. Verified against the official docs at
 * implementation time (Oct 2026):
 *   - 2026-03-10 — released Mar 10, 2026; current GA; no end-of-support scheduled ← DEFAULT
 *   - 2022-11-28 — supported through Mar 10, 2028 (the implicit default when the
 *                  header is omitted); pre-versioning baseline.
 *
 * Why 2026-03-10: it is the newest GA calendar version, giving the longest support
 * runway. We ALWAYS send the header explicitly (never rely on GitHub's implicit
 * default) so an upstream default change can never silently alter our behaviour.
 *
 * The version is overridable via `GITHUB_API_VERSION` for a controlled upgrade,
 * validated against the supported set at construction. Centralized here so the
 * version string is NOT scattered across the codebase.
 *
 * Deprecation policy: when GitHub ships a new calendar version we (1) bump
 * DEFAULT_API_VERSION / SUPPORTED_API_VERSIONS here, (2) review the breaking-change
 * notes for the endpoints we call, (3) re-run the contract tests.
 */

/** The default pinned version. */
export const DEFAULT_API_VERSION = "2026-03-10";

/** Versions currently accepted by this implementation (newest first). */
export const SUPPORTED_API_VERSIONS = ["2026-03-10", "2022-11-28"] as const;

/** The version-selection request header name. */
export const GITHUB_API_VERSION_HEADER = "x-github-api-version";

/** The fixed, allowlisted REST API host. No other host may be contacted (§7, §47). */
export const GITHUB_API_HOST = "https://api.github.com";

/** The media type that pins JSON responses to the selected API version. */
export const GITHUB_ACCEPT = "application/vnd.github+json";

const VERSION_RE = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Resolve + validate the configured API version. Throws if it is malformed or not
 * in the supported set (fail fast rather than call an unsupported version).
 */
export function resolveApiVersion(explicit?: string): string {
  const version = explicit ?? env.optional("GITHUB_API_VERSION") ?? DEFAULT_API_VERSION;
  if (!VERSION_RE.test(version)) {
    throw new Error(`Invalid GITHUB_API_VERSION '${version}' (expected e.g. '2026-03-10')`);
  }
  if (!(SUPPORTED_API_VERSIONS as readonly string[]).includes(version)) {
    throw new Error(
      `Unsupported GitHub API version '${version}'. Supported: ${SUPPORTED_API_VERSIONS.join(", ")}`,
    );
  }
  return version;
}

export function isSupportedApiVersion(version: string): boolean {
  return (SUPPORTED_API_VERSIONS as readonly string[]).includes(version);
}
