import { describe, expect, it } from "vitest";
import { APPROVED_CHROMIUM_ARGS, browserEnv, launchOptions, PINNED_PLAYWRIGHT_VERSION } from "./playwright-runtime.js";
import { assertBrowserDestination, sanitizeFilename, sanitizeUrl } from "./guard.js";
import { originMatches, parseOriginRule, profileFromEnv, resolveProfile } from "./policy.js";
import { credentialSourceFromVault } from "./credentials.js";

const publicResolver = async () => ["93.184.216.34"];

describe("browser policy", () => {
  it("matches exact origins and one-label wildcards only", () => {
    const exact = parseOriginRule("https://example.com");
    const wild = parseOriginRule("https://*.example.com");
    expect(originMatches(new URL("https://example.com/path"), exact)).toBe(true);
    expect(originMatches(new URL("https://evil.example.com/"), exact)).toBe(false);
    expect(originMatches(new URL("https://example.com.attacker.example/"), exact)).toBe(false);
    expect(originMatches(new URL("https://a.example.com/"), wild)).toBe(true);
    expect(originMatches(new URL("https://example.com/"), wild)).toBe(false);
    expect(originMatches(new URL("https://a.b.example.com/"), wild)).toBe(false);
  });

  it("rejects public-suffix wildcards and caller runtime overrides", () => {
    expect(() => resolveProfile({ id: "bad", allowedOrigins: ["https://*.com"] })).toThrow(/wildcard/i);
    expect(() => resolveProfile({ id: "bad", allowedOrigins: ["https://*.co.uk"] })).toThrow(/wildcard/i);
    const profile = profileFromEnv({ BROWSER_ALLOWED_ORIGINS: "https://example.com" });
    expect(profile?.internalAllowHosts).toBeUndefined();
    expect(profileFromEnv({})).toBeUndefined();
  });

  it("redacts sensitive query parameters and traversal filenames", () => {
    expect(sanitizeUrl("https://allowed.example/cb?access_token=SUPERTOKEN&ok=1")).toBe(
      "https://allowed.example/cb?access_token=REDACTED&ok=1",
    );
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(() => sanitizeFilename("..")).toThrow(/filename/i);
  });

  it("blocks unsafe schemes, private addresses, and rebinding", async () => {
    const profile = resolveProfile({ id: "web", allowedOrigins: ["https://allowed.example"] });
    await expect(assertBrowserDestination("javascript:alert(1)", profile)).rejects.toMatchObject({
      code: "BROWSER_NAVIGATION_BLOCKED",
    });
    await expect(assertBrowserDestination("https://127.0.0.1/", profile)).rejects.toMatchObject({
      code: "BROWSER_SSRF_BLOCKED",
    });
    await expect(
      assertBrowserDestination("https://rebind.example/", profile, {
        resolver: async () => ["10.2.0.1"],
      }),
    ).rejects.toMatchObject({ code: "BROWSER_SSRF_BLOCKED" });
    const url = await assertBrowserDestination("https://allowed.example/path", profile, { resolver: publicResolver });
    expect(url.hostname).toBe("allowed.example");
  });

  it("keeps Chromium launch options server-owned", () => {
    expect(PINNED_PLAYWRIGHT_VERSION).toBe("1.63.0");
    expect(APPROVED_CHROMIUM_ARGS.join(" ")).not.toContain("no-sandbox");
    expect(APPROVED_CHROMIUM_ARGS.join(" ")).not.toContain("load-extension");
    const env = browserEnv({
      PATH: "/usr/bin",
      AWS_SECRET_ACCESS_KEY: "LEAK",
      AWS_SESSION_TOKEN: "LEAK",
      GITHUB_APP_PRIVATE_KEY: "LEAK",
      DATABASE_URL: "postgres://leak",
    });
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(launchOptions().args).toEqual([...APPROVED_CHROMIUM_ARGS]);
    expect(launchOptions().headless).toBe(true);
  });

  it("reveals vault secrets only for the owning organization", async () => {
    const source = credentialSourceFromVault({
      async reveal(id, organizationId) {
        return id === "cred" && organizationId === "org-a" ? "s3cret-password-value" : undefined;
      },
    });
    expect(await source.reveal("org-a", "cred")).toBe("s3cret-password-value");
    expect(await source.reveal("org-b", "cred")).toBeUndefined();
  });
});
