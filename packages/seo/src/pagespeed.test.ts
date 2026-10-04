import { describe, expect, it } from "vitest";
import {
  normalizePageSpeed,
  PageSpeedClient,
  pageSpeedStatus,
  type PsHttpRequest,
  type PsHttpResponse,
  type PageSpeedTransport,
} from "./pagespeed.js";

class FakePs implements PageSpeedTransport {
  lastUrl = "";
  constructor(private readonly res: PsHttpResponse) {}
  async send(req: PsHttpRequest): Promise<PsHttpResponse> {
    this.lastUrl = req.url;
    return this.res;
  }
}

const SAMPLE = {
  lighthouseResult: {
    lighthouseVersion: "11.0.0",
    categories: { performance: { score: 0.92 } },
    audits: {
      "largest-contentful-paint": { numericValue: 1800 },
      "cumulative-layout-shift": { numericValue: 0.05 },
      "first-contentful-paint": { numericValue: 1200 },
      "server-response-time": { numericValue: 200 },
      "total-blocking-time": { numericValue: 150 },
    },
  },
  loadingExperience: {
    metrics: {
      LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2100 },
      CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 8 },
      INTERACTION_TO_NEXT_PAINT: { percentile: 190 },
    },
  },
};

describe("PageSpeed (CONTRACT, §22)", () => {
  it("normalizes lab + field Core Web Vitals and performance score", () => {
    const n = normalizePageSpeed("https://example.com/", "MOBILE", SAMPLE);
    expect(n.performanceScore).toBe(92);
    expect(n.lab.lcpMs).toBe(1800);
    expect(n.lab.cls).toBe(0.05);
    expect(n.field.lcpMs).toBe(2100);
    expect(n.field.cls).toBe(0.08); // percentile/100
    expect(n.field.inpMs).toBe(190);
    expect(n.lighthouseVersion).toBe("11.0.0");
    expect(n.observedAt).toBeTruthy();
  });

  it("client is locked to the Google host + sends key/strategy", async () => {
    const t = new FakePs({ status: 200, headers: {}, body: JSON.stringify(SAMPLE) });
    const client = new PageSpeedClient({ apiKey: "KEY", transport: t });
    await client.runPageSpeed("https://example.com/", "DESKTOP");
    expect(t.lastUrl).toContain("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
    expect(t.lastUrl).toContain("strategy=DESKTOP");
    expect(t.lastUrl).toContain("key=KEY");
  });

  it("requires an API key (provider config, never faked)", () => {
    expect(() => new PageSpeedClient({ apiKey: "" })).toThrow();
    expect(pageSpeedStatus(false)).toBe("UNAVAILABLE");
    expect(pageSpeedStatus(true)).toBe("HEALTHY");
  });

  it("throws a typed error on API failure", async () => {
    const client = new PageSpeedClient({
      apiKey: "KEY",
      transport: new FakePs({ status: 429, headers: {}, body: JSON.stringify({ error: { message: "quota" } }) }),
    });
    await expect(client.runPageSpeed("https://example.com/", "MOBILE")).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});
