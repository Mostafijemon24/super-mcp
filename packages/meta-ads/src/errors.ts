import { AppError, Errors } from "@super-mcp/core";

/**
 * Meta Graph API error normalization (§31).
 *
 * Maps Meta's error surface onto Super MCP's typed error hierarchy so no raw
 * provider internals leak as the only error contract. Sanitized provider details
 * (error code/subcode, type, HTTP status, fbtrace_id) are preserved in `details`
 * for debugging — never any secret material (§49).
 *
 * Meta error shape:
 *   { "error": { "message": "...", "type": "OAuthException", "code": 190,
 *                "error_subcode": 460, "fbtrace_id": "A..." } }
 */

interface RawMetaError {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

export interface MetaErrorDetail {
  readonly code?: number;
  readonly subcode?: number;
  readonly type?: string;
  readonly status: number;
  readonly fbtraceId?: string;
}

export function extractFbtraceId(body: unknown): string | undefined {
  return (body as RawMetaError | undefined)?.error?.fbtrace_id;
}

function messageFrom(body: unknown, fallback: string): string {
  const m = (body as RawMetaError | undefined)?.error?.message;
  return typeof m === "string" && m.length > 0 ? m : fallback;
}

// Token-invalidation codes (expired / revoked / changed password).
const TOKEN_CODES = new Set([190, 102, 463, 467]);
// Permission / capability codes.
const PERMISSION_CODES = new Set([10, 200, 294, 299, 3]);
// Rate-limit / throttling codes.
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80004]);
// Temporary platform failures.
const TRANSIENT_CODES = new Set([1, 2, 368]);

/**
 * Normalize an HTTP error response from the Graph API to an AppError. `status` is
 * the HTTP status; `body` is the parsed JSON error payload.
 */
export function normalizeMetaError(status: number, body: unknown, fbtraceId?: string): AppError {
  const raw = (body as RawMetaError | undefined)?.error;
  const code = raw?.code;
  const subcode = raw?.error_subcode;
  const trace = fbtraceId ?? raw?.fbtrace_id;
  const message = messageFrom(body, `Meta API error (status ${status})`);
  const details: Record<string, unknown> = {
    ...(code !== undefined ? { code } : {}),
    ...(subcode !== undefined ? { subcode } : {}),
    ...(raw?.type ? { type: raw.type } : {}),
    status,
    ...(trace ? { fbtraceId: trace } : {}),
  };

  // Code-first mapping (more specific than HTTP status alone).
  if (code !== undefined) {
    if (TOKEN_CODES.has(code)) {
      return Errors.connectionRevoked(`Meta authentication failed: ${message}`, details);
    }
    if (PERMISSION_CODES.has(code)) {
      return Errors.forbidden(`Meta permission denied: ${message}`, { details });
    }
    if (RATE_LIMIT_CODES.has(code)) {
      return Errors.rateLimited(`Meta rate limit reached: ${message}`, { details });
    }
    if (TRANSIENT_CODES.has(code)) {
      return Errors.providerUnavailable(`Meta API temporarily unavailable: ${message}`, { details });
    }
    if (code === 100) {
      return Errors.validation(`Invalid Meta request: ${message}`, details);
    }
  }

  // Fall back to HTTP status mapping.
  switch (status) {
    case 400:
      return Errors.validation(`Invalid Meta request: ${message}`, details);
    case 401:
      return Errors.connectionRevoked(`Meta authentication failed: ${message}`, details);
    case 403:
      return Errors.forbidden(`Meta permission denied: ${message}`, { details });
    case 404:
      return Errors.notFound(`Meta resource not found: ${message}`, { details });
    case 429:
      return Errors.rateLimited(`Meta rate limit exceeded: ${message}`, { details });
    case 500:
    case 502:
    case 503:
    case 504:
      return Errors.providerUnavailable(`Meta API unavailable: ${message}`, { details });
    default:
      return Errors.remoteError(`Meta API error: ${message}`, details);
  }
}
