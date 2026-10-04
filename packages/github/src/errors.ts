import { AppError, Errors } from "@super-mcp/core";

/**
 * GitHub REST API error normalization (§41).
 *
 * Maps GitHub's error surface onto Super MCP's typed error hierarchy so no raw
 * provider internals leak as the only error contract. Sanitized provider details
 * (HTTP status, documentation_url, rate-limit metadata, request id) are preserved
 * in `details` for debugging — never any secret material (§47).
 *
 * GitHub error shape:
 *   { "message": "...", "documentation_url": "...", "errors": [ ... ] }
 * A 403 can mean either "forbidden" or "rate limited"; we disambiguate using the
 * rate-limit headers / message, never by guessing.
 */

interface RawGitHubError {
  message?: string;
  documentation_url?: string;
  errors?: unknown;
}

export interface GitHubRateLimit {
  readonly limit?: number;
  readonly remaining?: number;
  readonly reset?: number;
  readonly retryAfterSeconds?: number;
}

/** Extract normalized rate-limit metadata from response headers (§42). */
export function parseRateLimit(headers: Record<string, string>): GitHubRateLimit {
  const num = (v: string | undefined): number | undefined => {
    if (v === undefined) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const out: GitHubRateLimit = {
    ...(headers["x-ratelimit-limit"] !== undefined ? { limit: num(headers["x-ratelimit-limit"]) } : {}),
    ...(headers["x-ratelimit-remaining"] !== undefined
      ? { remaining: num(headers["x-ratelimit-remaining"]) }
      : {}),
    ...(headers["x-ratelimit-reset"] !== undefined ? { reset: num(headers["x-ratelimit-reset"]) } : {}),
    ...(headers["retry-after"] !== undefined ? { retryAfterSeconds: num(headers["retry-after"]) } : {}),
  };
  return out;
}

function isRateLimited(status: number, headers: Record<string, string>, message: string): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  // A 403 is a rate limit when remaining is 0 or a retry-after / abuse message is present.
  const remaining = headers["x-ratelimit-remaining"];
  if (remaining !== undefined && Number(remaining) === 0) return true;
  if (headers["retry-after"] !== undefined) return true;
  return /rate limit|secondary rate|abuse/iu.test(message);
}

function messageFrom(body: unknown, fallback: string): string {
  const m = (body as RawGitHubError | undefined)?.message;
  return typeof m === "string" && m.length > 0 ? m : fallback;
}

/**
 * Normalize an HTTP error response from the GitHub API to an AppError.
 */
export function normalizeGitHubError(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): AppError {
  const message = messageFrom(body, `GitHub API error (status ${status})`);
  const docUrl = (body as RawGitHubError | undefined)?.documentation_url;
  const requestId = headers["x-github-request-id"];
  const rate = parseRateLimit(headers);
  const details: Record<string, unknown> = {
    status,
    ...(docUrl ? { documentationUrl: docUrl } : {}),
    ...(requestId ? { requestId } : {}),
    ...(Object.keys(rate).length > 0 ? { rateLimit: rate } : {}),
  };

  if (isRateLimited(status, headers, message)) {
    return Errors.rateLimited(`GitHub rate limit reached: ${message}`, { details });
  }

  switch (status) {
    case 401:
      // Token invalid/expired/revoked → the connection must be re-established.
      return Errors.connectionRevoked(`GitHub authentication failed: ${message}`, details);
    case 403:
      return Errors.forbidden(`GitHub permission denied: ${message}`, { details });
    case 404:
      return Errors.notFound(`GitHub resource not found: ${message}`, { details });
    case 409:
      return new AppError("CONFLICT", `GitHub conflict: ${message}`, { details });
    case 410:
      return Errors.notFound(`GitHub resource gone: ${message}`, { details });
    case 422:
      return Errors.validation(`GitHub validation failed: ${message}`, details);
    case 500:
    case 502:
    case 503:
    case 504:
      return Errors.providerUnavailable(`GitHub API unavailable: ${message}`, { details });
    default:
      if (status >= 500) return Errors.providerUnavailable(`GitHub API unavailable: ${message}`, { details });
      return Errors.remoteError(`GitHub API error: ${message}`, details);
  }
}
