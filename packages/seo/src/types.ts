/**
 * Normalized internal SEO DTOs (§7, §8, §29, §30).
 *
 * These are the Super MCP contract — raw external API responses are NEVER the
 * primary contract. Every externally-sourced value carries its data source and
 * freshness so the AI layer (and users) can trust provenance (§29, §43).
 */

/** Finding severity (§8). */
export const Severity = {
  INFO: "INFO",
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
  CRITICAL: "CRITICAL",
} as const;
export type Severity = (typeof Severity)[keyof typeof Severity];

/** Tri-state (plus UNKNOWN) check result — never claim PASS without evidence (§13). */
export const CheckState = {
  PASS: "PASS",
  WARN: "WARN",
  FAIL: "FAIL",
  /** Evidence to decide was unavailable. Distinct from a real FAIL. */
  UNKNOWN: "UNKNOWN",
} as const;
export type CheckState = (typeof CheckState)[keyof typeof CheckState];

/** Finding category (§8). */
export const FindingCategory = {
  META: "META",
  INDEXATION: "INDEXATION",
  SITEMAP: "SITEMAP",
  ROBOTS: "ROBOTS",
  STRUCTURED_DATA: "STRUCTURED_DATA",
  INTERNAL_LINKS: "INTERNAL_LINKS",
  PERFORMANCE: "PERFORMANCE",
  CONTENT: "CONTENT",
  TECHNICAL: "TECHNICAL",
  SEARCH_CONSOLE: "SEARCH_CONSOLE",
} as const;
export type FindingCategory = (typeof FindingCategory)[keyof typeof FindingCategory];

/** Data source transparency (§29, §30). Every result identifies where it came from. */
export const SourceType = {
  WEBSITE_HTML: "WEBSITE_HTML",
  ROBOTS_TXT: "ROBOTS_TXT",
  SITEMAP_XML: "SITEMAP_XML",
  GOOGLE_SEARCH_CONSOLE: "GOOGLE_SEARCH_CONSOLE",
  PAGESPEED: "PAGESPEED",
} as const;
export type SourceType = (typeof SourceType)[keyof typeof SourceType];

export interface DataSource {
  readonly type: SourceType;
  /** When the underlying evidence was observed from the source. */
  readonly observedAt: string;
  /** Set when the value came from the cache rather than a live fetch (§42, §43). */
  readonly cachedAt?: string;
  /** True when the data is older than its freshness window (§43). */
  readonly stale?: boolean;
  /** Optional provider version (e.g. PageSpeed/Lighthouse) for reproducibility. */
  readonly providerVersion?: string;
}

/** A single piece of evidence backing a finding (§9). */
export interface Evidence {
  readonly description: string;
  readonly observed?: string | number | boolean | null;
  readonly expected?: string | number | boolean | null;
  readonly source: DataSource;
}

/** A proposed fix for a finding (§8, §31). Planning only — never executed here. */
export interface SEORecommendation {
  readonly summary: string;
  readonly detail?: string;
  /** Whether a (future) tool exists to apply this automatically. */
  readonly actionAvailable: boolean;
}

/** The SEO finding model (§8). Every field is mandatory for trust. */
export interface SEOFinding {
  readonly findingId: string;
  readonly websiteId: string;
  readonly category: FindingCategory;
  readonly severity: Severity;
  readonly title: string;
  readonly description: string;
  readonly evidence: readonly Evidence[];
  readonly affectedResource: string;
  /** 0..1 — how confident we are in this finding given the evidence (§9). */
  readonly confidence: number;
  readonly recommendation?: SEORecommendation;
  readonly actionAvailable: boolean;
  readonly requiresApproval: boolean;
  readonly reversible: boolean;
  /** How a future action would be independently verified (§52). */
  readonly verificationMethod?: string;
  readonly sources: readonly SourceType[];
  readonly detectedAt: string;
}

/** The deterministic SEO Health Score (§10, §44). NOT an official "Google score". */
export interface SEOScore {
  readonly label: "SEO Health Score";
  /** 0..100, deterministic for the same evidence + config. */
  readonly value: number;
  readonly grade: "A" | "B" | "C" | "D" | "F";
  readonly factors: ReadonlyArray<{
    readonly factor: string;
    readonly weight: number;
    readonly state: CheckState;
    readonly impact: number;
  }>;
  readonly modelVersion: string;
}

/** A normalized page snapshot (§7, §14). */
export interface SEOPage {
  readonly url: string;
  readonly finalUrl: string;
  readonly httpStatus: number;
  readonly title?: string;
  readonly titleLength?: number;
  readonly metaDescription?: string;
  readonly metaDescriptionLength?: number;
  readonly canonical?: string;
  readonly robotsMeta?: string;
  readonly xRobotsTag?: string;
  readonly h1: readonly string[];
  readonly headingOutline: ReadonlyArray<{ readonly level: number; readonly text: string }>;
  readonly hreflang: ReadonlyArray<{ readonly lang: string; readonly href: string }>;
  readonly openGraph: Readonly<Record<string, string>>;
  readonly twitter: Readonly<Record<string, string>>;
  readonly structuredData: readonly StructuredDataItem[];
  readonly images: { readonly total: number; readonly withAlt: number; readonly withoutAlt: number };
  readonly internalLinks: readonly string[];
  readonly externalLinks: readonly string[];
  readonly wordCount: number;
  readonly indexable: boolean;
  readonly indexabilityReasons: readonly string[];
  readonly source: DataSource;
}

export interface StructuredDataItem {
  readonly format: "JSON_LD" | "MICRODATA" | "RDFA";
  readonly types: readonly string[];
  readonly valid: boolean;
  readonly errors: readonly string[];
}

/** A planned (not executed) action (§31). */
export interface SEOAction {
  readonly actionId: string;
  readonly target: string;
  readonly operation: string;
  readonly currentState?: string;
  readonly proposedState?: string;
  readonly reason: string;
  readonly evidence: readonly Evidence[];
  readonly risk: "LOW" | "MEDIUM" | "HIGH";
  readonly requiresApproval: boolean;
  readonly reversible: boolean;
  readonly rollbackStrategy?: string;
  readonly verificationStrategy: string;
  /** Whether a tool to execute this exists today (false in Phase 10 — §32, §33). */
  readonly executable: boolean;
}

export interface SEOActionPlan {
  readonly websiteId: string;
  readonly generatedAt: string;
  readonly actions: readonly SEOAction[];
  readonly note: string;
}

/** Observed-vs-technical indexation split (§17, §30) — never flattened. */
export interface IndexationResult {
  readonly url: string;
  readonly technicalIndexability: CheckState;
  readonly technicalReasons: readonly string[];
  readonly observedGoogleIndexation: "INDEXED" | "NOT_INDEXED" | "UNKNOWN";
  readonly sources: readonly SourceType[];
}
