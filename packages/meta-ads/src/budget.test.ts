import { describe, expect, it } from "vitest";
import { classifyFinancialChange, computeAmountChange } from "@super-mcp/core";
import { DEFAULT_META_BUDGET_GUARDRAILS } from "./budget.js";
import { toMinorUnits } from "./currency.js";

const G = DEFAULT_META_BUDGET_GUARDRAILS;

describe("Meta budget guardrails on the shared financial policy (§23, §25, §68)", () => {
  it("computes an integer-only +900% change ($50 → $500) as HIGH", () => {
    const change = computeAmountChange(toMinorUnits(50, "USD"), toMinorUnits(500, "USD"));
    expect(change.deltaMinor).toBe(45000);
    expect(Math.round(change.percentChange)).toBe(900);
    const a = classifyFinancialChange(change, G);
    expect(a.risk).toBe("HIGH");
    expect(a.requiresExplicitConfirmation).toBe(false);
  });

  it("classifies an extreme +5000% change ($50 → $2550) as BLOCKED", () => {
    const change = computeAmountChange(toMinorUnits(50, "USD"), toMinorUnits(2550, "USD"));
    expect(Math.round(change.percentChange)).toBe(5000);
    const a = classifyFinancialChange(change, G);
    expect(a.risk).toBe("BLOCKED");
    expect(a.requiresExplicitConfirmation).toBe(true);
  });

  it("treats a small increase as ELEVATED and a decrease as NORMAL", () => {
    const up = classifyFinancialChange(computeAmountChange(5000, 6500), G); // +30%
    expect(up.risk).toBe("ELEVATED");
    const down = classifyFinancialChange(computeAmountChange(5000, 2500), G);
    expect(down.risk).toBe("NORMAL");
  });

  it("blocks on absolute size even when percent is modest", () => {
    // +50% but absolute delta exceeds the block-absolute threshold.
    const change = computeAmountChange(4_000_000, 6_000_000);
    const a = classifyFinancialChange(change, G);
    expect(a.risk).toBe("BLOCKED");
  });

  it("rejects non-integer minor units (no float money math)", () => {
    expect(() => computeAmountChange(50.5, 100)).toThrow(/integer minor units/u);
  });
});
