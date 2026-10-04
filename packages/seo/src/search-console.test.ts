import { describe, expect, it } from "vitest";
import {
  buildSearchAnalyticsBody,
  normalizeGoogleError,
  parseSearchAnalytics,
  parseSites,
  SearchConsoleClient,
  SearchConsolePropertyResolver,
  type ScHttpRequest,
  type ScHttpResponse,
  type SearchConsoleTransport,
} from "./search-console.js";

class FakeSc implements SearchConsoleTransport {
  lastUrl = "";
  constructor(private readonly handler: (req: ScHttpRequest) => ScHttpResponse) {}
  async send(req: ScHttpRequest): Promise<ScHttpResponse> {
    this.lastUrl = req.url;
    return this.handler(req);
  }
}

const ok = (body: unknown): ScHttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(body) });

describe("Search Console (CONTRACT, §23–§28, §47)", () => {
  it("client targets the fixed SC host + encodes the property", async () => {
    const t = new FakeSc(() => ok({ rows: [] }));
    const client = new SearchConsoleClient({ transport: t });
    await client.searchAnalytics("token", "sc-domain:example.com", { startDate: "2026-01-01", endDate: "2026-01-31" });
    expect(t.lastUrl).toContain("https://searchconsole.googleapis.com/webmasters/v3/sites/");
    expect(t.lastUrl).toContain(encodeURIComponent("sc-domain:example.com"));
  });

  it("normalizes Google error statuses to the AppError taxonomy", () => {
    expect(normalizeGoogleError(401, {}, "x").code).toBe("CONNECTION_REVOKED");
    expect(normalizeGoogleError(403, {}, "x").code).toBe("FORBIDDEN");
    expect(normalizeGoogleError(404, {}, "x").code).toBe("NOT_FOUND");
    expect(normalizeGoogleError(429, {}, "x").code).toBe("RATE_LIMITED");
    expect(normalizeGoogleError(500, {}, "x").code).toBe("PROVIDER_UNAVAILABLE");
    expect(normalizeGoogleError(400, {}, "x").code).toBe("VALIDATION");
  });

  it("throws a typed error on a 4xx API response", async () => {
    const client = new SearchConsoleClient({
      transport: new FakeSc(() => ({ status: 403, headers: {}, body: JSON.stringify({ error: { message: "no access" } }) })),
    });
    await expect(client.listSites("t")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("parses site entries + classifies property types", () => {
    const props = parseSites({
      siteEntry: [
        { siteUrl: "sc-domain:example.com", permissionLevel: "siteOwner" },
        { siteUrl: "https://example.com/", permissionLevel: "siteFullUser" },
      ],
    });
    expect(props.find((p) => p.siteUrl === "sc-domain:example.com")!.type).toBe("DOMAIN");
    expect(props.find((p) => p.siteUrl === "https://example.com/")!.type).toBe("URL_PREFIX");
  });

  it("resolver is deterministic: explicit/validate, single, REQUIRES_INPUT, NOT_FOUND", () => {
    const a = { siteUrl: "sc-domain:a.com", type: "DOMAIN" as const };
    const b = { siteUrl: "https://b.com/", type: "URL_PREFIX" as const };
    expect(SearchConsolePropertyResolver.resolve([a], undefined).siteUrl).toBe("sc-domain:a.com");
    expect(SearchConsolePropertyResolver.resolve([a, b], "https://b.com/").siteUrl).toBe("https://b.com/");
    expect(() => SearchConsolePropertyResolver.resolve([a, b], undefined)).toThrow(/multiple/i);
    expect(() => SearchConsolePropertyResolver.resolve([a, b], "https://x.com/")).toThrow(/not accessible/i);
    expect(() => SearchConsolePropertyResolver.resolve([], undefined)).toThrow(/no accessible/i);
  });

  it("validates the date range (order + max window) and never silently alters it (§28)", () => {
    expect(() => buildSearchAnalyticsBody({ startDate: "2026-02-01", endDate: "2026-01-01" })).toThrow(/<= endDate/);
    expect(() => buildSearchAnalyticsBody({ startDate: "2020-01-01", endDate: "2026-01-01" })).toThrow(/exceeds/);
    const body = buildSearchAnalyticsBody({ startDate: "2026-01-01", endDate: "2026-01-31", dimensions: ["query"] });
    expect(body).toMatchObject({ startDate: "2026-01-01", endDate: "2026-01-31", dimensions: ["query"] });
  });

  it("rejects unknown dimensions (allowlist only)", () => {
    expect(() =>
      buildSearchAnalyticsBody({ startDate: "2026-01-01", endDate: "2026-01-31", dimensions: ["evil"] as never }),
    ).toThrow();
  });

  it("normalizes analytics rows", () => {
    const { rows } = parseSearchAnalytics({ rows: [{ keys: ["buy shoes"], clicks: 10, impressions: 100, ctr: 0.1, position: 3 }] });
    expect(rows[0]).toEqual({ keys: ["buy shoes"], clicks: 10, impressions: 100, ctr: 0.1, position: 3 });
  });
});
