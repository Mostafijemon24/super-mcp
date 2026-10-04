import { describe, expect, it } from "vitest";
import {
  DEFAULT_API_VERSION,
  SUPPORTED_API_VERSIONS,
  isSupportedApiVersion,
  metaOAuthEndpoints,
  resolveApiVersion,
} from "./api-version.js";

describe("Meta API version pinning (§7)", () => {
  it("defaults to the verified current version v26.0", () => {
    expect(DEFAULT_API_VERSION).toBe("v26.0");
    expect(resolveApiVersion()).toBe("v26.0");
  });

  it("accepts an explicit supported version", () => {
    expect(resolveApiVersion("v25.0")).toBe("v25.0");
  });

  it("rejects a malformed version", () => {
    expect(() => resolveApiVersion("26")).toThrow(/Invalid META_API_VERSION/u);
  });

  it("rejects an unsupported version", () => {
    expect(() => resolveApiVersion("v10.0")).toThrow(/Unsupported Meta API version/u);
  });

  it("knows the supported set", () => {
    expect(isSupportedApiVersion("v26.0")).toBe(true);
    expect(isSupportedApiVersion("v1.0")).toBe(false);
    expect(SUPPORTED_API_VERSIONS[0]).toBe("v26.0");
  });

  it("builds versioned OAuth endpoints on the correct hosts", () => {
    const ep = metaOAuthEndpoints("v26.0");
    expect(ep.authorizationEndpoint).toBe("https://www.facebook.com/v26.0/dialog/oauth");
    expect(ep.tokenEndpoint).toBe("https://graph.facebook.com/v26.0/oauth/access_token");
  });
});
