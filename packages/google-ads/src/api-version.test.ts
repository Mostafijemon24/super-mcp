import { describe, expect, it } from "vitest";
import { DEFAULT_API_VERSION, isSupportedApiVersion, resolveApiVersion } from "./api-version.js";

// UNIT
describe("api-version", () => {
  it("defaults to the pinned version", () => {
    expect(resolveApiVersion()).toBe(DEFAULT_API_VERSION);
  });

  it("accepts an explicit supported version", () => {
    expect(resolveApiVersion("v24")).toBe("v24");
  });

  it("rejects a malformed version", () => {
    expect(() => resolveApiVersion("25")).toThrow(/Invalid/);
  });

  it("rejects an unsupported (e.g. sunset v21) version", () => {
    expect(() => resolveApiVersion("v21")).toThrow(/Unsupported/);
    expect(isSupportedApiVersion("v21")).toBe(false);
    expect(isSupportedApiVersion(DEFAULT_API_VERSION)).toBe(true);
  });
});
