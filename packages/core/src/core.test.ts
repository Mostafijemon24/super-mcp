import { describe, expect, it } from "vitest";
import { AppError, Env, err, isErr, isOk, ok, prefixedId, secureToken, unwrap } from "./index.js";

describe("Result", () => {
  it("narrows ok/err correctly", () => {
    const good = ok(42);
    const bad = err(new Error("nope"));
    expect(isOk(good)).toBe(true);
    expect(isErr(bad)).toBe(true);
    expect(unwrap(good)).toBe(42);
  });

  it("unwrap throws on error", () => {
    expect(() => unwrap(err(new Error("boom")))).toThrow("boom");
  });
});

describe("AppError", () => {
  it("assigns correct default HTTP status per code", () => {
    expect(new AppError("UNAUTHENTICATED", "x").status).toBe(401);
    expect(new AppError("SCOPE_REQUIRED", "x").status).toBe(403);
    expect(new AppError("NOT_FOUND", "x").status).toBe(404);
    expect(new AppError("RATE_LIMITED", "x").status).toBe(429);
  });

  it("serialises required scopes", () => {
    const e = new AppError("SCOPE_REQUIRED", "need scope", {
      requiredScopes: ["google.ads.write"],
    });
    expect(e.toJSON()).toMatchObject({ error: "SCOPE_REQUIRED", requiredScopes: ["google.ads.write"] });
  });
});

describe("Env", () => {
  it("reads and validates values", () => {
    const e = new Env({ PORT: "8080", FLAG: "true" });
    expect(e.number("PORT")).toBe(8080);
    expect(e.boolean("FLAG")).toBe(true);
    expect(e.string("MISSING", "fallback")).toBe("fallback");
  });

  it("throws on missing required value", () => {
    const e = new Env({});
    expect(() => e.string("REQUIRED")).toThrow(/Missing required/);
  });

  it("throws on non-numeric number", () => {
    const e = new Env({ N: "abc" });
    expect(() => e.number("N")).toThrow(/must be a number/);
  });
});

describe("ids", () => {
  it("generates prefixed and secure tokens", () => {
    expect(prefixedId("conn")).toMatch(/^conn_[A-Za-z0-9_-]+$/);
    expect(secureToken(16)).toHaveLength(22); // 16 bytes base64url
  });
});
