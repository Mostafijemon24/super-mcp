import { describe, expect, it } from "vitest";
import { AppError } from "@super-mcp/core";
import { assertSafeUrl, isBlockedIp } from "./ssrf.js";

const stubResolver = (map: Record<string, string[]>) => async (h: string) => map[h] ?? [];

describe("isBlockedIp", () => {
  it("blocks IPv4 private/loopback/link-local/metadata ranges", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.5.4",
      "172.31.255.255",
      "192.168.0.1",
      "169.254.169.254", // cloud metadata
      "0.0.0.0",
      "100.64.0.1",
      "224.0.0.1",
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it("allows public IPv4", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.15.0.1", "172.32.0.1"]) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });

  it("blocks IPv6 loopback/ULA/link-local and mapped v4", () => {
    for (const ip of ["::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
  });
});

describe("assertSafeUrl", () => {
  it("rejects non-https by default", async () => {
    await expect(assertSafeUrl("http://example.com")).rejects.toBeInstanceOf(AppError);
  });

  it("allows http when opted in", async () => {
    const url = await assertSafeUrl("http://example.com", {
      allowHttp: true,
      resolver: stubResolver({ "example.com": ["93.184.216.34"] }),
    });
    expect(url.hostname).toBe("example.com");
  });

  it("blocks literal private IP in URL", async () => {
    await expect(assertSafeUrl("https://127.0.0.1/wp-json")).rejects.toMatchObject({
      code: "VALIDATION",
    });
    await expect(assertSafeUrl("https://169.254.169.254/latest/meta-data")).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("blocks localhost", async () => {
    await expect(assertSafeUrl("https://localhost/x")).rejects.toBeInstanceOf(AppError);
  });

  it("blocks hosts that resolve to private addresses (DNS rebinding defense)", async () => {
    await expect(
      assertSafeUrl("https://evil.example.com", {
        resolver: stubResolver({ "evil.example.com": ["10.0.0.5"] }),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("blocks when any resolved address is private", async () => {
    await expect(
      assertSafeUrl("https://mixed.example.com", {
        resolver: stubResolver({ "mixed.example.com": ["93.184.216.34", "127.0.0.1"] }),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("allows a public host", async () => {
    const url = await assertSafeUrl("https://site.example.com/wp-json/super-mcp/v1", {
      resolver: stubResolver({ "site.example.com": ["93.184.216.34"] }),
    });
    expect(url.pathname).toBe("/wp-json/super-mcp/v1");
  });

  it("rejects malformed URLs", async () => {
    await expect(assertSafeUrl("not a url")).rejects.toBeInstanceOf(AppError);
  });
});
