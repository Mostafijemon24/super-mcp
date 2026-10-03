import { describe, expect, it } from "vitest";
import { extractErrorCategory, normalizeGoogleAdsError } from "./errors.js";

function failure(category: string, message = "boom") {
  return {
    error: {
      code: 400,
      message: "Request contains an invalid argument.",
      status: "INVALID_ARGUMENT",
      details: [
        {
          "@type": "type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure",
          errors: [{ errorCode: { [category]: "SOME_ENUM" }, message }],
        },
      ],
    },
  };
}

// CONTRACT — Google error surface → typed AppError (§27)
describe("normalizeGoogleAdsError", () => {
  it("extracts the GoogleAdsFailure category", () => {
    expect(extractErrorCategory(failure("quotaError"))).toBe("quotaError");
  });

  it("maps authentication errors to CONNECTION_REVOKED", () => {
    expect(normalizeGoogleAdsError(401, failure("authenticationError")).code).toBe("CONNECTION_REVOKED");
  });

  it("maps authorization errors to FORBIDDEN", () => {
    expect(normalizeGoogleAdsError(403, failure("authorizationError")).code).toBe("FORBIDDEN");
  });

  it("maps quota errors to RATE_LIMITED", () => {
    expect(normalizeGoogleAdsError(429, failure("quotaError")).code).toBe("RATE_LIMITED");
  });

  it("maps request/query errors to VALIDATION", () => {
    expect(normalizeGoogleAdsError(400, failure("queryError")).code).toBe("VALIDATION");
  });

  it("maps unknown 5xx to PROVIDER_UNAVAILABLE", () => {
    expect(normalizeGoogleAdsError(503, {}).code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("preserves sanitized details (category, status, requestId) without secrets", () => {
    const err = normalizeGoogleAdsError(429, failure("quotaError"), "req-abc");
    expect(err.details).toMatchObject({ category: "quotaError", status: 429, googleRequestId: "req-abc" });
  });
});
