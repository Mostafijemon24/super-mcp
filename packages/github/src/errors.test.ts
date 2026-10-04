import { describe, expect, it } from "vitest";
import { normalizeGitHubError, parseRateLimit } from "./errors.js";

const body = (message: string) => ({ message, documentation_url: "https://docs.github.com" });

describe("normalizeGitHubError", () => {
  it("maps 401 → CONNECTION_REVOKED", () => {
    expect(normalizeGitHubError(401, body("Bad credentials")).code).toBe("CONNECTION_REVOKED");
  });

  it("maps a plain 403 → FORBIDDEN", () => {
    expect(normalizeGitHubError(403, body("Resource not accessible by integration")).code).toBe("FORBIDDEN");
  });

  it("maps a 403 with remaining=0 → RATE_LIMITED", () => {
    const err = normalizeGitHubError(403, body("API rate limit exceeded"), { "x-ratelimit-remaining": "0" });
    expect(err.code).toBe("RATE_LIMITED");
  });

  it("maps a 429 → RATE_LIMITED and preserves retry-after", () => {
    const err = normalizeGitHubError(429, body("Too many requests"), { "retry-after": "60" });
    expect(err.code).toBe("RATE_LIMITED");
    expect((err.details?.rateLimit as { retryAfterSeconds?: number }).retryAfterSeconds).toBe(60);
  });

  it("maps 404 → NOT_FOUND, 409 → CONFLICT, 422 → VALIDATION", () => {
    expect(normalizeGitHubError(404, body("Not Found")).code).toBe("NOT_FOUND");
    expect(normalizeGitHubError(409, body("Merge conflict")).code).toBe("CONFLICT");
    expect(normalizeGitHubError(422, body("Validation Failed")).code).toBe("VALIDATION");
  });

  it("maps 5xx and timeouts → PROVIDER_UNAVAILABLE", () => {
    expect(normalizeGitHubError(500, body("err")).code).toBe("PROVIDER_UNAVAILABLE");
    expect(normalizeGitHubError(503, body("err")).code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("preserves sanitized details without secrets", () => {
    const err = normalizeGitHubError(404, body("Not Found"), { "x-github-request-id": "ABC:123" });
    expect(err.details).toMatchObject({ status: 404, requestId: "ABC:123" });
    expect(JSON.stringify(err.details)).not.toMatch(/token|secret|authorization/iu);
  });

  it("parses rate-limit headers", () => {
    const rl = parseRateLimit({ "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4999", "x-ratelimit-reset": "1700000000" });
    expect(rl).toEqual({ limit: 5000, remaining: 4999, reset: 1700000000 });
  });
});
