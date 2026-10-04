import { AppError, Errors } from "@super-mcp/core";

export interface CloudflareRateLimit {
  readonly remaining?: number;
  readonly resetSeconds?: number;
  readonly retryAfterSeconds?: number;
}

/** Parse current REST rate-limit headers. Values are not hard-coded as policy. */
export function parseCloudflareRateLimit(headers: Record<string, string>): CloudflareRateLimit {
  const retry = headers["retry-after"];
  const policy = headers.ratelimit ?? "";
  const remaining = /(?:^|[;,])\s*r=(\d+)/u.exec(policy)?.[1];
  const reset = /(?:^|[;,])\s*t=(\d+)/u.exec(policy)?.[1];
  return {
    ...(remaining ? { remaining: Number(remaining) } : {}),
    ...(reset ? { resetSeconds: Number(reset) } : {}),
    ...(retry && Number.isFinite(Number(retry)) ? { retryAfterSeconds: Number(retry) } : {}),
  };
}

export function normalizeCloudflareError(status: number, headers: Record<string, string>): AppError {
  const rate = parseCloudflareRateLimit(headers);
  const details = {
    ...(headers["cf-ray"] ? { requestId: headers["cf-ray"] } : {}),
    ...(rate.retryAfterSeconds !== undefined ? { retryAfterSeconds: rate.retryAfterSeconds } : {}),
  };
  if (status === 401) return Errors.connectionRevoked("Cloudflare rejected the API token", details);
  if (status === 403) return Errors.scopeRequired([], "Cloudflare denied this operation");
  if (status === 404) return Errors.notFound("Cloudflare resource not found");
  if (status === 429) return Errors.rateLimited("Cloudflare rate limited the request", { details });
  if (status >= 500) return Errors.providerUnavailable("Cloudflare is unavailable", { details });
  return Errors.remoteError("Cloudflare request failed", details);
}
