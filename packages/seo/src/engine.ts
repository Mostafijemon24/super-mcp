import { createHash } from "node:crypto";
import {
  CheckState,
  FindingCategory,
  Severity,
  SourceType,
  type DataSource,
  type Evidence,
  type IndexationResult,
  type SEOAction,
  type SEOActionPlan,
  type SEOFinding,
  type SEOPage,
} from "./types.js";
import type { RobotsResult, SitemapResult } from "./website-provider.js";

/**
 * SEOAnalysisEngine — ANALYSIS ONLY (§4). It turns collected evidence into
 * findings, scores, and (read-only) action plans. It NEVER fetches, NEVER mutates,
 * and NEVER invents findings: every finding is derived deterministically from the
 * evidence it is handed, and carries that evidence + its source (§9, §29).
 */

function findingId(websiteId: string, category: string, rule: string, resource: string): string {
  return createHash("sha1").update(`${websiteId}|${category}|${rule}|${resource}`).digest("hex").slice(0, 12);
}

interface Rule {
  readonly rule: string;
  readonly category: FindingCategory;
  readonly severity: Severity;
  readonly when: (p: SEOPage) => boolean;
  readonly title: string;
  readonly describe: (p: SEOPage) => string;
  readonly evidence: (p: SEOPage) => Evidence[];
  readonly recommendation?: { summary: string; actionAvailable: boolean };
  readonly reversible: boolean;
  readonly verificationMethod?: string;
  readonly confidence: number;
}

function ev(description: string, source: DataSource, observed?: Evidence["observed"], expected?: Evidence["expected"]): Evidence {
  return { description, source, ...(observed !== undefined ? { observed } : {}), ...(expected !== undefined ? { expected } : {}) };
}

const PAGE_RULES: readonly Rule[] = [
  {
    rule: "not_https",
    category: FindingCategory.TECHNICAL,
    severity: Severity.HIGH,
    when: (p) => !p.finalUrl.startsWith("https:"),
    title: "Page not served over HTTPS",
    describe: (p) => `The final URL ${p.finalUrl} is not HTTPS.`,
    evidence: (p) => [ev("Final URL scheme", p.source, p.finalUrl, "https")],
    reversible: false,
    confidence: 1,
  },
  {
    rule: "missing_title",
    category: FindingCategory.META,
    severity: Severity.HIGH,
    when: (p) => !p.title || p.title.trim().length === 0,
    title: "Missing <title>",
    describe: () => "The page has no title element.",
    evidence: (p) => [ev("Title", p.source, p.title ?? "absent", "a descriptive title")],
    recommendation: { summary: "Add a descriptive <title> (10–60 chars).", actionAvailable: true },
    reversible: true,
    verificationMethod: "Re-fetch HTML and verify the <title> element.",
    confidence: 1,
  },
  {
    rule: "title_length",
    category: FindingCategory.META,
    severity: Severity.LOW,
    when: (p) => p.titleLength !== undefined && (p.titleLength < 10 || p.titleLength > 60),
    title: "Title length outside recommended range",
    describe: (p) => `Title length is ${p.titleLength} (recommended 10–60).`,
    evidence: (p) => [ev("Title length", p.source, p.titleLength ?? null, "10–60")],
    recommendation: { summary: "Adjust the title length toward 10–60 characters.", actionAvailable: true },
    reversible: true,
    verificationMethod: "Re-fetch HTML and measure the <title> length.",
    confidence: 0.8,
  },
  {
    rule: "missing_meta_description",
    category: FindingCategory.META,
    severity: Severity.MEDIUM,
    when: (p) => !p.metaDescription || p.metaDescription.trim().length === 0,
    title: "Missing meta description",
    describe: () => "The page has no meta description.",
    evidence: (p) => [ev("Meta description", p.source, p.metaDescription ?? "absent", "present")],
    recommendation: { summary: "Add a meta description (50–160 chars).", actionAvailable: true },
    reversible: true,
    verificationMethod: "Re-fetch HTML and verify the exact meta description.",
    confidence: 1,
  },
  {
    rule: "meta_description_length",
    category: FindingCategory.META,
    severity: Severity.LOW,
    when: (p) =>
      p.metaDescriptionLength !== undefined && (p.metaDescriptionLength < 50 || p.metaDescriptionLength > 160),
    title: "Meta description length outside recommended range",
    describe: (p) => `Meta description length is ${p.metaDescriptionLength} (recommended 50–160).`,
    evidence: (p) => [ev("Meta description length", p.source, p.metaDescriptionLength ?? null, "50–160")],
    recommendation: { summary: "Tune the meta description toward 50–160 characters.", actionAvailable: true },
    reversible: true,
    verificationMethod: "Re-fetch HTML and measure the meta description length.",
    confidence: 0.8,
  },
  {
    rule: "noindex",
    category: FindingCategory.INDEXATION,
    severity: Severity.HIGH,
    when: (p) => !p.indexable && p.httpStatus < 400,
    title: "Page is marked noindex",
    describe: (p) => `Technical indexability is blocked: ${p.indexabilityReasons.join("; ")}.`,
    evidence: (p) => [
      ev("Robots meta", p.source, p.robotsMeta ?? null),
      ev("X-Robots-Tag", p.source, p.xRobotsTag ?? null),
    ],
    recommendation: { summary: "Remove the noindex directive if the page should rank.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch HTML + headers and confirm no noindex directive.",
    confidence: 1,
  },
  {
    rule: "missing_h1",
    category: FindingCategory.CONTENT,
    severity: Severity.MEDIUM,
    when: (p) => p.h1.length === 0,
    title: "Missing H1 heading",
    describe: () => "The page has no H1 heading.",
    evidence: (p) => [ev("H1 count", p.source, 0, ">= 1")],
    recommendation: { summary: "Add a single descriptive H1.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch HTML and count H1 elements.",
    confidence: 1,
  },
  {
    rule: "multiple_h1",
    category: FindingCategory.CONTENT,
    severity: Severity.LOW,
    when: (p) => p.h1.length > 1,
    title: "Multiple H1 headings",
    describe: (p) => `The page has ${p.h1.length} H1 headings.`,
    evidence: (p) => [ev("H1 count", p.source, p.h1.length, "1")],
    recommendation: { summary: "Prefer a single H1 per page.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch HTML and count H1 elements.",
    confidence: 0.7,
  },
  {
    rule: "missing_canonical",
    category: FindingCategory.TECHNICAL,
    severity: Severity.LOW,
    when: (p) => !p.canonical,
    title: "Missing canonical link",
    describe: () => "The page has no rel=canonical link.",
    evidence: (p) => [ev("Canonical", p.source, "absent", "present")],
    recommendation: { summary: "Add a self-referential canonical where appropriate.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch HTML and verify the canonical link.",
    confidence: 0.9,
  },
  {
    rule: "low_alt_coverage",
    category: FindingCategory.CONTENT,
    severity: Severity.LOW,
    when: (p) => p.images.total > 0 && p.images.withAlt / p.images.total < 0.5,
    title: "Low image alt-text coverage",
    describe: (p) => `${p.images.withoutAlt} of ${p.images.total} images lack alt text.`,
    evidence: (p) => [ev("Images with alt", p.source, p.images.withAlt, p.images.total)],
    recommendation: { summary: "Add descriptive alt text to images.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch HTML and recompute alt coverage.",
    confidence: 0.9,
  },
  {
    rule: "invalid_structured_data",
    category: FindingCategory.STRUCTURED_DATA,
    severity: Severity.MEDIUM,
    when: (p) => p.structuredData.some((s) => !s.valid),
    title: "Invalid structured data",
    describe: () => "One or more JSON-LD blocks failed to parse.",
    evidence: (p) =>
      p.structuredData
        .filter((s) => !s.valid)
        .map((s) => ev("JSON-LD parse error", p.source, s.errors.join("; "))),
    recommendation: { summary: "Fix the malformed JSON-LD.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch page and validate JSON-LD parses.",
    confidence: 1,
  },
  {
    rule: "no_internal_links",
    category: FindingCategory.INTERNAL_LINKS,
    severity: Severity.MEDIUM,
    when: (p) => p.internalLinks.length === 0,
    title: "No internal links",
    describe: () => "The page links to no other pages on this site.",
    evidence: (p) => [ev("Internal link count", p.source, 0, ">= 1")],
    recommendation: { summary: "Add contextual internal links.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch HTML and count internal links.",
    confidence: 0.8,
  },
  {
    rule: "thin_content",
    category: FindingCategory.CONTENT,
    severity: Severity.LOW,
    when: (p) => p.wordCount < 100 && p.httpStatus < 400,
    title: "Thin content",
    describe: (p) => `The page has only ${p.wordCount} words.`,
    evidence: (p) => [ev("Word count", p.source, p.wordCount, ">= 300")],
    recommendation: { summary: "Expand the page content where appropriate.", actionAvailable: false },
    reversible: true,
    verificationMethod: "Re-fetch HTML and recount words (heuristic).",
    confidence: 0.6,
  },
];

export function generatePageFindings(websiteId: string, page: SEOPage): SEOFinding[] {
  const out: SEOFinding[] = [];
  for (const rule of PAGE_RULES) {
    if (!rule.when(page)) continue;
    out.push({
      findingId: findingId(websiteId, rule.category, rule.rule, page.finalUrl),
      websiteId,
      category: rule.category,
      severity: rule.severity,
      title: rule.title,
      description: rule.describe(page),
      evidence: rule.evidence(page),
      affectedResource: page.finalUrl,
      confidence: rule.confidence,
      ...(rule.recommendation
        ? { recommendation: { summary: rule.recommendation.summary, actionAvailable: rule.recommendation.actionAvailable } }
        : {}),
      actionAvailable: rule.recommendation?.actionAvailable ?? false,
      // Phase 10 has no SEO mutation tools; actions still require approval by design.
      requiresApproval: true,
      reversible: rule.reversible,
      ...(rule.verificationMethod ? { verificationMethod: rule.verificationMethod } : {}),
      sources: [page.source.type],
      detectedAt: new Date().toISOString(),
    });
  }
  return out;
}

export function generateRobotsFindings(websiteId: string, robots: RobotsResult): SEOFinding[] {
  const resource = robots.url;
  if (robots.state === CheckState.FAIL) {
    return [
      {
        findingId: findingId(websiteId, FindingCategory.ROBOTS, "missing_robots", resource),
        websiteId,
        category: FindingCategory.ROBOTS,
        severity: Severity.LOW,
        title: "robots.txt not found",
        description: `robots.txt returned HTTP ${robots.status ?? "error"}.`,
        evidence: [ev("robots.txt status", robots.source, robots.status ?? null, "200")],
        affectedResource: resource,
        confidence: 1,
        recommendation: { summary: "Add a robots.txt with a sitemap reference.", actionAvailable: false },
        actionAvailable: false,
        requiresApproval: true,
        reversible: true,
        verificationMethod: "Re-fetch robots.txt and parse it.",
        sources: [SourceType.ROBOTS_TXT],
        detectedAt: new Date().toISOString(),
      },
    ];
  }
  const parsed = robots.parsed;
  if (parsed && parsed.sitemaps.length === 0) {
    return [
      {
        findingId: findingId(websiteId, FindingCategory.ROBOTS, "no_sitemap_ref", resource),
        websiteId,
        category: FindingCategory.ROBOTS,
        severity: Severity.INFO,
        title: "robots.txt has no sitemap reference",
        description: "No Sitemap directive was found in robots.txt.",
        evidence: [ev("Sitemap directives", robots.source, 0, ">= 1")],
        affectedResource: resource,
        confidence: 0.9,
        recommendation: { summary: "Reference your sitemap from robots.txt.", actionAvailable: false },
        actionAvailable: false,
        requiresApproval: true,
        reversible: true,
        verificationMethod: "Re-fetch robots.txt and check for a Sitemap directive.",
        sources: [SourceType.ROBOTS_TXT],
        detectedAt: new Date().toISOString(),
      },
    ];
  }
  return [];
}

export function generateSitemapFindings(websiteId: string, sitemap: SitemapResult): SEOFinding[] {
  if (sitemap.state === CheckState.PASS) return [];
  const severity = sitemap.state === CheckState.FAIL ? Severity.MEDIUM : Severity.LOW;
  return [
    {
      findingId: findingId(websiteId, FindingCategory.SITEMAP, "sitemap_issue", sitemap.url),
      websiteId,
      category: FindingCategory.SITEMAP,
      severity,
      title: sitemap.state === CheckState.FAIL ? "Sitemap missing or invalid" : "Sitemap not recognized as XML",
      description: `Sitemap at ${sitemap.url} returned HTTP ${sitemap.status ?? "error"} / state ${sitemap.state}.`,
      evidence: [ev("Sitemap status", sitemap.source, sitemap.status ?? null, "200 + valid XML")],
      affectedResource: sitemap.url,
      confidence: 0.9,
      recommendation: { summary: "Publish a valid XML sitemap.", actionAvailable: false },
      actionAvailable: false,
      requiresApproval: true,
      reversible: true,
      verificationMethod: "Re-fetch the sitemap and validate XML.",
      sources: [SourceType.SITEMAP_XML],
      detectedAt: new Date().toISOString(),
    },
  ];
}

/**
 * Build an indexation result that keeps TECHNICAL indexability separate from
 * OBSERVED Google indexation (§17, §30). The observed value is UNKNOWN unless a
 * Search Console source supplies it — never inferred from HTML alone.
 */
export function buildIndexation(page: SEOPage, observed?: "INDEXED" | "NOT_INDEXED"): IndexationResult {
  const sources: SourceType[] = [page.source.type];
  if (observed) sources.push(SourceType.GOOGLE_SEARCH_CONSOLE);
  return {
    url: page.finalUrl,
    technicalIndexability: page.indexable ? CheckState.PASS : CheckState.FAIL,
    technicalReasons: page.indexabilityReasons,
    observedGoogleIndexation: observed ?? "UNKNOWN",
    sources,
  };
}

/**
 * Turn findings into a read-only action plan (§31, §32). No action is executed;
 * `executable` is false for all actions in Phase 10 (no SEO mutation tools yet).
 */
export function planActions(websiteId: string, findings: readonly SEOFinding[]): SEOActionPlan {
  const riskFor = (s: Severity): SEOAction["risk"] =>
    s === Severity.CRITICAL || s === Severity.HIGH ? "HIGH" : s === Severity.MEDIUM ? "MEDIUM" : "LOW";

  const actions: SEOAction[] = findings
    .filter((f) => f.recommendation)
    .map((f) => ({
      actionId: `act_${f.findingId}`,
      target: f.affectedResource,
      operation: f.recommendation!.summary,
      reason: f.description,
      evidence: f.evidence,
      risk: riskFor(f.severity),
      requiresApproval: true,
      reversible: f.reversible,
      rollbackStrategy: f.reversible ? "Restore the previous value captured before the change." : undefined,
      verificationStrategy: f.verificationMethod ?? "Re-fetch the resource and compare to the requested state.",
      executable: false,
    }))
    .map((a) => {
      const { rollbackStrategy, ...rest } = a;
      return rollbackStrategy ? { ...rest, rollbackStrategy } : rest;
    });

  return {
    websiteId,
    generatedAt: new Date().toISOString(),
    actions,
    note: "Read-only plan. No changes were made. Execution requires future, approval-gated, verified SEO mutation tools.",
  };
}
