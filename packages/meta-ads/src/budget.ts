import {
  classifyFinancialChange,
  computeAmountChange,
  env,
  type AmountChange,
  type FinancialGuardrailConfig,
  type FinancialRiskAssessment,
} from "@super-mcp/core";

/**
 * Meta budget guardrails (§23, §25) built on the shared, provider-agnostic
 * financial policy in `@super-mcp/core` (§26). The classification math is shared
 * with Google Ads; only the thresholds (policy configuration) and the minor-unit
 * normalization (currency.ts) are Meta-specific. Thresholds are env-overridable —
 * they are configuration, not hardcoded business rules — and the PolicyEngine +
 * approval gate remain authoritative.
 */

export const DEFAULT_META_BUDGET_GUARDRAILS: FinancialGuardrailConfig = {
  moderatePercent: 20,
  highPercent: 100,
  blockPercent: 1000,
  // +1,000,000 minor units/day absolute (e.g. +$10,000/day for a 2-decimal currency).
  blockAbsoluteMinor: 1_000_000,
};

export function loadMetaBudgetGuardrails(): FinancialGuardrailConfig {
  return {
    moderatePercent: env.number("META_BUDGET_MODERATE_PCT", DEFAULT_META_BUDGET_GUARDRAILS.moderatePercent),
    highPercent: env.number("META_BUDGET_HIGH_PCT", DEFAULT_META_BUDGET_GUARDRAILS.highPercent),
    blockPercent: env.number("META_BUDGET_BLOCK_PCT", DEFAULT_META_BUDGET_GUARDRAILS.blockPercent),
    blockAbsoluteMinor: env.number(
      "META_BUDGET_BLOCK_ABS_MINOR",
      DEFAULT_META_BUDGET_GUARDRAILS.blockAbsoluteMinor,
    ),
  };
}

export { computeAmountChange, classifyFinancialChange };
export type { AmountChange, FinancialGuardrailConfig, FinancialRiskAssessment };
