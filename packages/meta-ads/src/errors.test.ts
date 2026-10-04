import { describe, expect, it } from "vitest";
import { extractFbtraceId, normalizeMetaError } from "./errors.js";

function metaError(code: number, message = "boom", subcode?: number): unknown {
  return {
    error: {
      message,
      type: "OAuthException",
      code,
      ...(subcode !== undefined ? { error_subcode: subcode } : {}),
      fbtrace_id: "Axxxx",
    },
  };
}

describe("Meta error normalization (§31)", () => {
  it("maps token codes to CONNECTION_REVOKED", () => {
    expect(normalizeMetaError(400, metaError(190)).code).toBe("CONNECTION_REVOKED");
    expect(normalizeMetaError(400, metaError(463)).code).toBe("CONNECTION_REVOKED");
  });

  it("maps permission codes to FORBIDDEN", () => {
    expect(normalizeMetaError(403, metaError(200)).code).toBe("FORBIDDEN");
    expect(normalizeMetaError(400, metaError(10)).code).toBe("FORBIDDEN");
  });

  it("maps rate-limit codes to RATE_LIMITED", () => {
    expect(normalizeMetaError(400, metaError(17)).code).toBe("RATE_LIMITED");
    expect(normalizeMetaError(400, metaError(80004)).code).toBe("RATE_LIMITED");
  });

  it("maps invalid-parameter code 100 to VALIDATION", () => {
    expect(normalizeMetaError(400, metaError(100)).code).toBe("VALIDATION");
  });

  it("maps transient codes to PROVIDER_UNAVAILABLE", () => {
    expect(normalizeMetaError(500, metaError(2)).code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("falls back to HTTP status when no code is present", () => {
    expect(normalizeMetaError(404, {}).code).toBe("NOT_FOUND");
    expect(normalizeMetaError(429, {}).code).toBe("RATE_LIMITED");
    expect(normalizeMetaError(503, {}).code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("preserves sanitized details (code/type/fbtrace) but never secrets", () => {
    const err = normalizeMetaError(400, metaError(190, "token expired", 460));
    expect(err.details).toMatchObject({ code: 190, subcode: 460, type: "OAuthException", fbtraceId: "Axxxx" });
    expect(JSON.stringify(err.details)).not.toMatch(/access_token|secret/u);
  });

  it("extracts fbtrace id", () => {
    expect(extractFbtraceId(metaError(1))).toBe("Axxxx");
    expect(extractFbtraceId({})).toBeUndefined();
  });
});
