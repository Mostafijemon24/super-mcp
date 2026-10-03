import { describe, expect, it } from "vitest";
import {
  classifyBudgetChange,
  computeBudgetChange,
  fromMicros,
  toMicros,
} from "./budget.js";

// UNIT — budget math + guardrail classification (§20–§21, §49)
describe("budget", () => {
  it("converts units <-> micros", () => {
    expect(toMicros(50)).toBe(50_000_000);
    expect(fromMicros(500_000_000)).toBe(500);
  });

  it("computes delta and percentage change ($50 -> $500 = +900%)", () => {
    const change = computeBudgetChange(toMicros(50), toMicros(500));
    expect(change.deltaMicros).toBe(toMicros(450));
    expect(Math.round(change.percentChange)).toBe(900);
    expect(change.direction).toBe("increase");
  });

  it("classifies a +900% increase as HIGH risk", () => {
    const assessment = classifyBudgetChange(computeBudgetChange(toMicros(50), toMicros(500)));
    expect(assessment.risk).toBe("HIGH");
    expect(assessment.requiresExplicitConfirmation).toBe(false);
  });

  it("classifies an extreme increase as BLOCKED requiring confirmation", () => {
    const assessment = classifyBudgetChange(computeBudgetChange(toMicros(10), toMicros(5000)));
    expect(assessment.risk).toBe("BLOCKED");
    expect(assessment.requiresExplicitConfirmation).toBe(true);
  });

  it("classifies a small increase as NORMAL", () => {
    const assessment = classifyBudgetChange(computeBudgetChange(toMicros(100), toMicros(110)));
    expect(assessment.risk).toBe("NORMAL");
  });

  it("treats decreases as NORMAL", () => {
    const change = computeBudgetChange(toMicros(500), toMicros(50));
    expect(change.direction).toBe("decrease");
    expect(classifyBudgetChange(change).risk).toBe("NORMAL");
  });
});
