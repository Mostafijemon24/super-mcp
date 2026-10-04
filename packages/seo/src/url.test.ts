import { describe, expect, it } from "vitest";
import { assertWithinWebsite, isSameSite, normalizeUrl, resolveHref, stripWww } from "./url.js";

describe("url normalization + domain binding (UNIT)", () => {
  it("normalizes host case, drops default port + fragment", () => {
    const u = normalizeUrl("HTTPS://Example.COM:443/Path?q=1#frag");
    expect(u.hostname).toBe("example.com");
    expect(u.port).toBe("");
    expect(u.hash).toBe("");
    expect(u.toString()).toBe("https://example.com/Path?q=1");
  });

  it("rejects non-http(s) schemes", () => {
    expect(() => normalizeUrl("ftp://example.com")).toThrow();
    expect(() => normalizeUrl("javascript:alert(1)")).toThrow();
    expect(() => normalizeUrl("not a url")).toThrow();
  });

  it("treats www and apex as same site, and subdomains as same site", () => {
    const base = normalizeUrl("https://example.com");
    expect(isSameSite(normalizeUrl("https://www.example.com/x"), base)).toBe(true);
    expect(isSameSite(normalizeUrl("https://blog.example.com"), base)).toBe(true);
    expect(isSameSite(normalizeUrl("https://example.com/a/b"), base)).toBe(true);
  });

  it("rejects different registrable domains (including look-alikes)", () => {
    const base = normalizeUrl("https://example.com");
    expect(isSameSite(normalizeUrl("https://evil.com"), base)).toBe(false);
    expect(isSameSite(normalizeUrl("https://example.com.evil.com"), base)).toBe(false);
    expect(isSameSite(normalizeUrl("https://notexample.com"), base)).toBe(false);
  });

  it("assertWithinWebsite throws target_not_allowed for off-domain URLs", () => {
    expect(() => assertWithinWebsite("https://attacker.com/x", "https://example.com")).toThrow();
    const ok = assertWithinWebsite("https://example.com/page", "https://example.com");
    expect(ok.toString()).toBe("https://example.com/page");
  });

  it("stripWww + resolveHref behave sensibly", () => {
    expect(stripWww("www.example.com")).toBe("example.com");
    const base = normalizeUrl("https://example.com/dir/");
    expect(resolveHref("../x", base)?.toString()).toBe("https://example.com/x");
    expect(resolveHref("mailto:a@b.com", base)).toBeUndefined();
  });
});
