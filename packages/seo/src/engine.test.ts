import { describe, expect, it } from "vitest";
import { buildIndexation, generatePageFindings, planActions } from "./engine.js";
import { FindingCategory, Severity, SourceType, type SEOPage } from "./types.js";

function page(overrides: Partial<SEOPage> = {}): SEOPage {
  return {
    url: "https://example.com/",
    finalUrl: "https://example.com/",
    httpStatus: 200,
    title: "Title here ok",
    titleLength: 13,
    metaDescription: "A sufficiently long and reasonable meta description for the page.",
    metaDescriptionLength: 62,
    canonical: "https://example.com/",
    h1: ["One"],
    headingOutline: [{ level: 1, text: "One" }],
    hreflang: [],
    openGraph: {},
    twitter: {},
    structuredData: [],
    images: { total: 0, withAlt: 0, withoutAlt: 0 },
    internalLinks: ["https://example.com/a"],
    externalLinks: [],
    wordCount: 500,
    indexable: true,
    indexabilityReasons: [],
    source: { type: SourceType.WEBSITE_HTML, observedAt: "2026-01-01T00:00:00.000Z" },
    ...overrides,
  };
}

describe("SEOAnalysisEngine (UNIT, §8, §9)", () => {
  it("produces no high-severity findings for a healthy page", () => {
    const findings = generatePageFindings("w1", page());
    expect(findings.some((f) => f.severity === Severity.HIGH || f.severity === Severity.CRITICAL)).toBe(false);
  });

  it("generates an evidence-backed missing-meta-description finding", () => {
    const findings = generatePageFindings("w1", page({ metaDescription: undefined, metaDescriptionLength: undefined }));
    const f = findings.find((x) => x.title.includes("meta description"));
    expect(f).toBeDefined();
    expect(f!.category).toBe(FindingCategory.META);
    expect(f!.evidence.length).toBeGreaterThan(0);
    expect(f!.evidence[0]!.source.type).toBe(SourceType.WEBSITE_HTML);
    expect(f!.confidence).toBeGreaterThan(0);
    // Deterministic, stable finding id for the same input.
    const again = generatePageFindings("w1", page({ metaDescription: undefined, metaDescriptionLength: undefined }));
    expect(again.find((x) => x.title.includes("meta description"))!.findingId).toBe(f!.findingId);
  });

  it("flags noindex as a HIGH indexation finding", () => {
    const findings = generatePageFindings("w1", page({ indexable: false, indexabilityReasons: ["meta robots: noindex"] }));
    const f = findings.find((x) => x.category === FindingCategory.INDEXATION);
    expect(f?.severity).toBe(Severity.HIGH);
  });

  it("keeps technical indexability separate from observed Google indexation (§30)", () => {
    const idx = buildIndexation(page({ indexable: true }));
    expect(idx.technicalIndexability).toBe("PASS");
    expect(idx.observedGoogleIndexation).toBe("UNKNOWN"); // never inferred from HTML
    const idx2 = buildIndexation(page({ indexable: true }), "NOT_INDEXED");
    expect(idx2.technicalIndexability).toBe("PASS");
    expect(idx2.observedGoogleIndexation).toBe("NOT_INDEXED");
    expect(idx2.sources).toContain(SourceType.GOOGLE_SEARCH_CONSOLE);
  });

  it("action plan is read-only: no action is executable in Phase 10 (§32)", () => {
    const findings = generatePageFindings("w1", page({ title: undefined, titleLength: undefined }));
    const plan = planActions("w1", findings);
    expect(plan.actions.length).toBeGreaterThan(0);
    expect(plan.actions.every((a) => a.executable === false)).toBe(true);
    expect(plan.actions.every((a) => a.verificationStrategy.length > 0)).toBe(true);
  });
});
