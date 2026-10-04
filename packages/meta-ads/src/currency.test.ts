import { describe, expect, it } from "vitest";
import {
  decimalDigits,
  formatMinor,
  fromMinorUnits,
  minorUnitsPer,
  parseMinorString,
  toMinorUnits,
} from "./currency.js";

describe("currency minor-unit conversion (§24, §55)", () => {
  it("uses 100 minor units for 2-decimal currencies", () => {
    expect(minorUnitsPer("USD")).toBe(100);
    expect(decimalDigits("USD")).toBe(2);
    expect(toMinorUnits(50, "USD")).toBe(5000);
    expect(toMinorUnits(500, "USD")).toBe(50000);
  });

  it("converts fractional amounts without floating-point drift", () => {
    // 12.34 * 100 in float is 1233.9999999999998 — string scaling must give 1234.
    expect(toMinorUnits(12.34, "USD")).toBe(1234);
    expect(toMinorUnits(0.1, "USD")).toBe(10);
    expect(toMinorUnits(0.07, "USD")).toBe(7);
  });

  it("handles zero-decimal currencies (JPY)", () => {
    expect(minorUnitsPer("JPY")).toBe(1);
    expect(decimalDigits("JPY")).toBe(0);
    expect(toMinorUnits(5000, "JPY")).toBe(5000);
    expect(() => toMinorUnits(50.5, "JPY")).toThrow(/more precision/u);
  });

  it("handles three-decimal currencies (KWD)", () => {
    expect(minorUnitsPer("KWD")).toBe(1000);
    expect(toMinorUnits(1.234, "KWD")).toBe(1234);
  });

  it("rejects zero/negative via precision and sign rules", () => {
    expect(toMinorUnits(0, "USD")).toBe(0);
    expect(() => toMinorUnits(-1, "USD")).toThrow(/>= 0/u);
    expect(() => toMinorUnits(1.234, "USD")).toThrow(/more precision/u);
  });

  it("round-trips and formats", () => {
    expect(fromMinorUnits(5000, "USD")).toBe(50);
    expect(formatMinor(5000, "USD")).toBe("50.00");
    expect(formatMinor(5000, "JPY")).toBe("5000");
  });

  it("parses integer minor strings from Meta, rejecting junk", () => {
    expect(parseMinorString("5000")).toBe(5000);
    expect(parseMinorString(5000)).toBe(5000);
    expect(parseMinorString("50.00")).toBeUndefined();
    expect(parseMinorString("abc")).toBeUndefined();
    expect(parseMinorString(undefined)).toBeUndefined();
  });

  it("rejects invalid currency codes", () => {
    expect(() => minorUnitsPer("US")).toThrow(/Invalid currency/u);
  });
});
