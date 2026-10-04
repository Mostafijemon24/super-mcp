/**
 * Generic financial-mutation guardrail policy (shared across ad providers).
 *
 * Phase 9 introduced budget guardrails inside the Google Ads vertex (in micros).
 * Phase 11 (§26) generalizes the *risk-classification* math into one provider-
 * agnostic module that operates purely on INTEGER MINOR UNITS so there is never a
 * floating-point calculation in a financial policy decision (§24). Provider-
 * specific unit normalization (micros vs currency minor units) stays in the
 * provider; only the unit-free delta/percentage/risk logic lives here.
 *
 * This module does NOT execute, approve, or audit anything — it produces a
 * deterministic assessment that the PolicyEngine + approval gate consume. The
 * executor's approval gate remains authoritative.
 */

/** The target whose monetary value is changing (for transparency/audit). */
export interface FinancialMutationPolicyContext {
  readonly provider: string;
  /** e.g. "campaign_budget" | "adset_budget" | "account_budget". */
  readonly targetType: string;
  /** ISO 4217 currency code (for reporting; math is unit-agnostic). */
  readonly currency: string;
  /** Current value in the currency's smallest integer unit. */
  readonly oldMinor: number;
  /** Requested value in the currency's smallest integer unit. */
  readonly newMinor: number;
}

export type FinancialDirection = "increase" | "decrease" | "unchanged";

export interface AmountChange {
  readonly oldMinor: number;
  readonly newMinor: number;
  readonly deltaMinor: number;
  /** Percentage change relative to the old value (Infinity if old was 0). */
  readonly percentChange: number;
  readonly direction: FinancialDirection;
}

/**
 * Compute an integer-only amount change. Inputs MUST already be integers in minor
 * units; non-integer input is a programming error and is rejected.
 */
export function computeAmountChange(oldMinor: number, newMinor: number): AmountChange {
  if (!Number.isInteger(oldMinor) || !Number.isInteger(newMinor)) {
    throw new Error("computeAmountChange requires integer minor units");
  }
  const deltaMinor = newMinor - oldMinor;
  const percentChange =
    oldMinor === 0 ? (newMinor === 0 ? 0 : Infinity) : (deltaMinor / oldMinor) * 100;
  const direction: FinancialDirection =
    deltaMinor > 0 ? "increase" : deltaMinor < 0 ? "decrease" : "unchanged";
  return { oldMinor, newMinor, deltaMinor, percentChange, direction };
}

export type FinancialRisk = "NORMAL" | "ELEVATED" | "HIGH" | "BLOCKED";

export interface FinancialGuardrailConfig {
  /** % increase above which the change is ELEVATED. */
  readonly moderatePercent: number;
  /** % increase above which the change is HIGH. */
  readonly highPercent: number;
  /** % increase above which the change is BLOCKED (needs explicit confirmation). */
  readonly blockPercent: number;
  /** Absolute increase (minor units) above which the change is BLOCKED. */
  readonly blockAbsoluteMinor: number;
}

export interface FinancialRiskAssessment {
  readonly risk: FinancialRisk;
  readonly reasons: readonly string[];
  readonly requiresExplicitConfirmation: boolean;
}

/**
 * Classify a financial change. Decreases and no-ops are NORMAL. Increases escalate
 * by percentage and absolute size; the most severe signal wins. The thresholds
 * are POLICY CONFIGURATION, not hardcoded business rules.
 */
export function classifyFinancialChange(
  change: AmountChange,
  config: FinancialGuardrailConfig,
): FinancialRiskAssessment {
  if (change.direction !== "increase") {
    return {
      risk: "NORMAL",
      reasons: [`${change.direction} within normal limits`],
      requiresExplicitConfirmation: false,
    };
  }

  const pct = change.percentChange;
  const abs = change.deltaMinor;
  const reasons: string[] = [];
  let risk: FinancialRisk = "NORMAL";

  if (pct > config.blockPercent) {
    risk = "BLOCKED";
    reasons.push(`+${pct.toFixed(0)}% exceeds block threshold (${config.blockPercent}%)`);
  } else if (abs >= config.blockAbsoluteMinor) {
    risk = "BLOCKED";
    reasons.push(
      `absolute increase ${abs} minor units exceeds block threshold ${config.blockAbsoluteMinor}`,
    );
  } else if (pct > config.highPercent) {
    risk = "HIGH";
    reasons.push(`+${pct.toFixed(0)}% exceeds high threshold (${config.highPercent}%)`);
  } else if (pct > config.moderatePercent) {
    risk = "ELEVATED";
    reasons.push(`+${pct.toFixed(0)}% exceeds moderate threshold (${config.moderatePercent}%)`);
  } else {
    reasons.push(`+${pct.toFixed(0)}% within normal limits`);
  }

  return { risk, reasons, requiresExplicitConfirmation: risk === "BLOCKED" };
}
