import { CheckState, type SEOPage, type SEOScore } from "./types.js";

/**
 * SEO Health Score (§10, §44) — a DETERMINISTIC, documented model. This is NOT an
 * official "Google SEO score"; it is Super MCP's own transparent health metric.
 *
 * Model (v1.0.0): each factor has a fixed weight (weights sum to 100) and is
 * evaluated to a state multiplier: PASS = 1.0, WARN = 0.5, FAIL = 0.0. UNKNOWN
 * factors (evidence unavailable) are EXCLUDED from both numerator and denominator
 * so missing evidence never silently penalizes. The score is:
 *
 *   value = round(100 * Σ(weight_i * multiplier_i) / Σ(weight_i))   [included only]
 *
 * For identical evidence + identical model version, the output is identical (§44).
 */

export const SCORE_MODEL_VERSION = "1.0.0";

const MULTIPLIER: Record<CheckState, number | undefined> = {
  PASS: 1,
  WARN: 0.5,
  FAIL: 0,
  UNKNOWN: undefined, // excluded
};

interface FactorDef {
  readonly factor: string;
  readonly weight: number;
  readonly evaluate: (page: SEOPage) => CheckState;
}

/** The fixed factor table. Order + weights are part of the documented model. */
export const SCORE_FACTORS: readonly FactorDef[] = [
  { factor: "https", weight: 5, evaluate: (p) => (p.finalUrl.startsWith("https:") ? CheckState.PASS : CheckState.FAIL) },
  { factor: "indexable", weight: 15, evaluate: (p) => (p.indexable ? CheckState.PASS : CheckState.FAIL) },
  {
    factor: "title_present",
    weight: 15,
    evaluate: (p) => (p.title && p.title.trim().length > 0 ? CheckState.PASS : CheckState.FAIL),
  },
  {
    factor: "title_length",
    weight: 5,
    evaluate: (p) => {
      if (p.titleLength === undefined) return CheckState.UNKNOWN;
      return p.titleLength >= 10 && p.titleLength <= 60 ? CheckState.PASS : CheckState.WARN;
    },
  },
  {
    factor: "meta_description_present",
    weight: 10,
    evaluate: (p) =>
      p.metaDescription && p.metaDescription.trim().length > 0 ? CheckState.PASS : CheckState.FAIL,
  },
  {
    factor: "meta_description_length",
    weight: 5,
    evaluate: (p) => {
      if (p.metaDescriptionLength === undefined) return CheckState.UNKNOWN;
      return p.metaDescriptionLength >= 50 && p.metaDescriptionLength <= 160
        ? CheckState.PASS
        : CheckState.WARN;
    },
  },
  {
    factor: "single_h1",
    weight: 10,
    evaluate: (p) => (p.h1.length === 1 ? CheckState.PASS : p.h1.length === 0 ? CheckState.FAIL : CheckState.WARN),
  },
  { factor: "canonical_present", weight: 8, evaluate: (p) => (p.canonical ? CheckState.PASS : CheckState.WARN) },
  {
    factor: "image_alt_coverage",
    weight: 7,
    evaluate: (p) => {
      if (p.images.total === 0) return CheckState.UNKNOWN;
      const ratio = p.images.withAlt / p.images.total;
      return ratio >= 0.9 ? CheckState.PASS : ratio >= 0.5 ? CheckState.WARN : CheckState.FAIL;
    },
  },
  {
    factor: "structured_data",
    weight: 8,
    evaluate: (p) => {
      if (p.structuredData.length === 0) return CheckState.WARN;
      return p.structuredData.every((s) => s.valid) ? CheckState.PASS : CheckState.FAIL;
    },
  },
  {
    factor: "internal_links",
    weight: 7,
    evaluate: (p) => (p.internalLinks.length >= 1 ? CheckState.PASS : CheckState.WARN),
  },
  {
    factor: "content_depth",
    weight: 5,
    evaluate: (p) => (p.wordCount >= 300 ? CheckState.PASS : p.wordCount >= 100 ? CheckState.WARN : CheckState.FAIL),
  },
];

function grade(value: number): SEOScore["grade"] {
  if (value >= 90) return "A";
  if (value >= 75) return "B";
  if (value >= 60) return "C";
  if (value >= 40) return "D";
  return "F";
}

export function computeSeoScore(page: SEOPage): SEOScore {
  const factors: SEOScore["factors"][number][] = [];
  let num = 0;
  let den = 0;
  for (const def of SCORE_FACTORS) {
    const state = def.evaluate(page);
    const mult = MULTIPLIER[state];
    const impact = mult === undefined ? 0 : Math.round(def.weight * mult * 100) / 100;
    factors.push({ factor: def.factor, weight: def.weight, state, impact });
    if (mult === undefined) continue;
    num += def.weight * mult;
    den += def.weight;
  }
  const value = den === 0 ? 0 : Math.round((100 * num) / den);
  return { label: "SEO Health Score", value, grade: grade(value), factors, modelVersion: SCORE_MODEL_VERSION };
}
