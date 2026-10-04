import { describe, expect, it } from "vitest";
import {
  DEFAULT_API_VERSION,
  GITHUB_API_HOST,
  SUPPORTED_API_VERSIONS,
  isSupportedApiVersion,
  resolveApiVersion,
} from "./api-version.js";

describe("GitHub API version", () => {
  it("defaults to the current GA calendar version", () => {
    expect(DEFAULT_API_VERSION).toBe("2026-03-10");
    expect(resolveApiVersion()).toBe("2026-03-10");
  });

  it("accepts a supported explicit version", () => {
    expect(resolveApiVersion("2022-11-28")).toBe("2022-11-28");
  });

  it("rejects a malformed version", () => {
    expect(() => resolveApiVersion("v26")).toThrow(/Invalid/u);
    expect(() => resolveApiVersion("latest")).toThrow(/Invalid/u);
  });

  it("rejects an unsupported (but well-formed) version", () => {
    expect(() => resolveApiVersion("2019-01-01")).toThrow(/Unsupported/u);
  });

  it("exposes the fixed REST host and supported set", () => {
    expect(GITHUB_API_HOST).toBe("https://api.github.com");
    expect([...SUPPORTED_API_VERSIONS]).toContain("2026-03-10");
    expect(isSupportedApiVersion("2026-03-10")).toBe(true);
    expect(isSupportedApiVersion("1999-01-01")).toBe(false);
  });
});
