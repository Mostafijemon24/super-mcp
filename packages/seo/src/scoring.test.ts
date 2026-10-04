import { describe, expect, it } from "vitest";
import { computeSeoScore, SCORE_FACTORS, SCORE_MODEL_VERSION } from "./scoring.js";
import { SourceType, type SEOPage } from "./types.js";

function page(overrides: Partial<SEOPage> = {}): SEOPage {
  return {
    url: "https://example.com/",
    finalUrl: "https://example.com/",
    httpStatus: 200,
    title: "A reasonable title",
    titleLength: 18,
    metaDescription: "A reasonably long meta description that fits nicely in range.",
    metaDescriptionLength: 60,
    canonical: "https://example.com/",
    h1: ["Welcome"],
    headingOutline: [{ level: 1, text: "Welcome" }],
    hreflang: [],
    openGraph: {},
    twitter: {},
    structuredData: [{ format: "JSON_LD", types: ["Organization"], valid: true, errors: [] }],
    images: { total: 4, withAlt: 4, withoutAlt: 0 },
    internalLinks: ["https://example.com/a"],
    externalLinks: [],
    wordCount: 800,
    indexable: true,
    indexabilityReasons: [],
    source: { type: SourceType.WEBSITE_HTML, observedAt: "2026-01-01T00:00:00.000Z" },
    ...overrides,
  };
}

describe("SEO Health Score (UNIT, §10, §44)", () => {
  it("weights sum to 100", () => {
    expect(SCORE_FACTORS.reduce((a, f) => a + f.weight, 0)).toBe(100);
  });

  it("is deterministic for identical evidence", () => {
    const p = page();
    const a = computeSeoScore(p);
    const b = computeSeoScore(p);
    expect(a.value).toBe(b.value);
    expect(a).toEqual(b);
    expect(a.modelVersion).toBe(SCORE_MODEL_VERSION);
  });

  it("a healthy page scores high (A)", () => {
    const s = computeSeoScore(page());
    expect(s.value).toBeGreaterThanOrEqual(90);
    expect(s.grade).toBe("A");
  });

  it("missing title + noindex sharply lowers the score", () => {
    const bad = computeSeoScore(
      page({ title: undefined, titleLength: undefined, indexable: false, indexabilityReasons: ["noindex"] }),
    );
    const good = computeSeoScore(page());
    expect(bad.value).toBeLessThan(good.value);
  });

  it("excludes UNKNOWN factors from the denominator (no evidence → no penalty)", () => {
    // No images → image_alt_coverage is UNKNOWN and must not drag the score down.
    const noImages = computeSeoScore(page({ images: { total: 0, withAlt: 0, withoutAlt: 0 } }));
    expect(noImages.factors.find((f) => f.factor === "image_alt_coverage")!.state).toBe("UNKNOWN");
    expect(noImages.value).toBeGreaterThanOrEqual(90);
  });
});
