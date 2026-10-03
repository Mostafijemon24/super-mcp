import { AppError, Errors } from "@super-mcp/core";

/**
 * Google Ads API error normalization (§27).
 *
 * Maps the provider's error surface onto Super MCP's typed error hierarchy so no
 * raw provider internals leak as the only error contract. Sanitized provider
 * details (error code category, HTTP status, Google request id) are preserved in
 * `details` for debugging — never any secret material.
 */

export interface GoogleAdsErrorDetail {
  readonly category?: string;
  readonly status: number;
  readonly message: string;
  readonly requestId?: string;
}

interface RawGoogleError {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{
      "@type"?: string;
      errors?: Array<{
        errorCode?: Record<string, string>;
        message?: string;
      }>;
    }>;
  };
}

/** Extract the first GoogleAdsFailure error-code category (e.g. "quotaError"). */
export function extractErrorCategory(body: unknown): string | undefined {
  const raw = body as RawGoogleError | undefined;
  const details = raw?.error?.details;
  if (!Array.isArray(details)) return undefined;
  for (const d of details) {
    const first = d.errors?.[0]?.errorCode;
    if (first && typeof first === "object") {
      const key = Object.keys(first)[0];
      if (key) return key;
    }
  }
  return undefined;
}

function messageFrom(body: unknown, fallback: string): string {
  const raw = body as RawGoogleError | undefined;
  const nested = raw?.error?.details?.[0]?.errors?.[0]?.message;
  if (typeof nested === "string" && nested.length > 0) return nested;
  const top = raw?.error?.message;
  if (typeof top === "string" && top.length > 0) return top;
  return fallback;
}

/**
 * Normalize an HTTP error response from the Google Ads API to an AppError.
 * `status` is the HTTP status; `body` is the parsed JSON error payload.
 */
export function normalizeGoogleAdsError(
  status: number,
  body: unknown,
  requestId?: string,
): AppError {
  const category = extractErrorCategory(body);
  const message = messageFrom(body, `Google Ads API error (status ${status})`);
  const details: Record<string, unknown> = {
    ...(category ? { category } : {}),
    status,
    ...(requestId ? { googleRequestId: requestId } : {}),
  };

  // Category-first mapping (more specific than HTTP status alone).
  switch (category) {
    case "authenticationError":
      return Errors.connectionRevoked(`Google authentication failed: ${message}`, details);
    case "authorizationError":
    case "headerError":
      return Errors.forbidden(`Google authorization denied: ${message}`, { details });
    case "quotaError":
    case "resourceCountLimitExceededError":
      return Errors.rateLimited(`Google Ads quota/limit reached: ${message}`, { details });
    case "requestError":
    case "fieldError":
    case "fieldMaskError":
    case "queryError":
      return Errors.validation(`Invalid Google Ads request: ${message}`, details);
    default:
      break;
  }

  // Fall back to HTTP status mapping.
  switch (status) {
    case 400:
      return Errors.validation(`Invalid Google Ads request: ${message}`, details);
    case 401:
      return Errors.connectionRevoked(`Google authentication failed: ${message}`, details);
    case 403:
      return Errors.forbidden(`Google authorization denied: ${message}`, { details });
    case 404:
      return Errors.notFound(`Google Ads resource not found: ${message}`, { details });
    case 429:
      return Errors.rateLimited(`Google Ads rate limit exceeded: ${message}`, { details });
    case 500:
    case 502:
    case 503:
    case 504:
      return Errors.providerUnavailable(`Google Ads API unavailable: ${message}`, { details });
    default:
      return Errors.remoteError(`Google Ads API error: ${message}`, details);
  }
}
