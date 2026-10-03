import { env } from "@super-mcp/core";

/**
 * Budget change math + guardrail classification (§20–§21).
 *
 * Google Ads budgets are expressed in micros (1 currency unit = 1,000,000
 * micros). This module computes the old→new delta and percentage change, and
 * classifies the risk. Thresholds are POLICY CONFIGURATION (env-overridable), not
 * hardcoded business rules — the PolicyEngine + approval gate remain
 * authoritative; this classification feeds them and adds an explicit-confirmation
 * gate for extreme changes.
 */

export const MICROS_PER_UNIT = 1_000_000;

export function toMicros(units: number): number {
  return Math.round(units * MICROS_PER_UNIT);
}

export function fromMicros(micros: number): number {
  return micros / MICROS_PER_UNIT;
}

export interface BudgetChange {
  readonly oldMicros: number;
  readonly newMicros: number;
  readonly deltaMicros: number;
  /** Percentage change relative to the old value (Infinity if old was 0). */
  readonly percentChange: number;
  readonly direction: "increase" | "decrease" | "unchanged";
}

export function computeBudgetChange(oldMicros: number, newMicros: number): BudgetChange {
  const deltaMicros = newMicros - oldMicros;
  const percentChange =
    oldMicros === 0 ? (newMicros === 0 ? 0 : Infinity) : (deltaMicros / oldMicros) * 100;
  const direction = deltaMicros > 0 ? "increase" : deltaMicros < 0 ? "decrease" : "unchanged";
  return { oldMicros, newMicros, deltaMicros, percentChange, direction };
}

export type BudgetRisk = "NORMAL" | "ELEVATED" | "HIGH" | "BLOCKED";

export interface BudgetGuardrailConfig {
  /** % increase above which the change is ELEVATED. */
  readonly moderatePercent: number;
  /** % increase above which the change is HIGH. */
  readonly highPercent: number;
  /** % increase above which the change is BLOCKED (needs explicit confirmation). */
  readonly blockPercent: number;
  /** Absolute daily increase (micros) above which the change is BLOCKED. */
  readonly blockAbsoluteMicros: number;
}

export const DEFAULT_BUDGET_GUARDRAILS: BudgetGuardrailConfig = {
  moderatePercent: 20,
  highPercent: 100,
  blockPercent: 1000,
  blockAbsoluteMicros: 1000 * MICROS_PER_UNIT, // +1000 units/day absolute
};

export function loadBudgetGuardrails(): BudgetGuardrailConfig {
  return {
    moderatePercent: env.number("GA_BUDGET_MODERATE_PCT", DEFAULT_BUDGET_GUARDRAILS.moderatePercent),
    highPercent: env.number("GA_BUDGET_HIGH_PCT", DEFAULT_BUDGET_GUARDRAILS.highPercent),
    blockPercent: env.number("GA_BUDGET_BLOCK_PCT", DEFAULT_BUDGET_GUARDRAILS.blockPercent),
    blockAbsoluteMicros: env.number(
      "GA_BUDGET_BLOCK_ABS_MICROS",
      DEFAULT_BUDGET_GUARDRAILS.blockAbsoluteMicros,
    ),
  };
}

export interface BudgetRiskAssessment {
  readonly risk: BudgetRisk;
  readonly reasons: string[];
  readonly requiresExplicitConfirmation: boolean;
}

/**
 * Classify a budget change. Decreases and no-ops are NORMAL. Increases escalate
 * by percentage and absolute size; the most severe signal wins.
 */
export function classifyBudgetChange(
  change: BudgetChange,
  config: BudgetGuardrailConfig = DEFAULT_BUDGET_GUARDRAILS,
): BudgetRiskAssessment {
  const reasons: string[] = [];
  if (change.direction !== "increase") {
    return { risk: "NORMAL", reasons: [`${change.direction} within normal limits`], requiresExplicitConfirmation: false };
  }

  const pct = change.percentChange;
  const abs = change.deltaMicros;
  let risk: BudgetRisk = "NORMAL";

  if (pct > config.blockPercent) {
    risk = "BLOCKED";
    reasons.push(`+${pct.toFixed(0)}% exceeds block threshold (${config.blockPercent}%)`);
  } else if (abs >= config.blockAbsoluteMicros) {
    risk = "BLOCKED";
    reasons.push(
      `absolute increase ${fromMicros(abs).toFixed(2)} exceeds block threshold ${fromMicros(config.blockAbsoluteMicros).toFixed(2)}`,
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
