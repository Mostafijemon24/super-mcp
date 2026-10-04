import { Errors } from "@super-mcp/core";

/**
 * Currency-aware minor-unit conversion (§24).
 *
 * Meta budgets are expressed in the ad account's currency MINOR units as integer
 * strings (e.g. a USD `daily_budget` of "5000" = $50.00; a JPY `daily_budget` of
 * "5000" = ¥5000 because JPY has no minor unit). All financial math in Super MCP
 * is performed on INTEGER minor units — never floating point (§24, §55) — so this
 * module is the single place that converts between a human major-unit amount and
 * the integer minor units Meta expects.
 *
 * The offset ("currency_offset" in Meta terms) is the number of minor units per
 * major unit: 100 for most currencies, 1 for zero-decimal currencies, 1000 for
 * three-decimal currencies. We keep an explicit allowlist and default to 100.
 */

/** Zero-decimal currencies (1 minor unit = 1 major unit). */
const ZERO_DECIMAL = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
  "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

/** Three-decimal currencies (1000 minor units = 1 major unit). */
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

const CURRENCY_RE = /^[A-Z]{3}$/u;

/** Minor units per 1 major unit for a currency. Defaults to 100. */
export function minorUnitsPer(currency: string): number {
  const code = currency.toUpperCase();
  if (!CURRENCY_RE.test(code)) {
    throw Errors.validation(`Invalid currency code '${currency}'`);
  }
  if (ZERO_DECIMAL.has(code)) return 1;
  if (THREE_DECIMAL.has(code)) return 1000;
  return 100;
}

/** Number of fractional digits for a currency (for display/validation). */
export function decimalDigits(currency: string): number {
  const per = minorUnitsPer(currency);
  return per === 1 ? 0 : per === 1000 ? 3 : 2;
}

/**
 * Convert a major-unit amount (e.g. 50 or 12.34) to integer minor units, using
 * exact decimal-string scaling to avoid binary floating-point drift. Rejects
 * negatives, non-finite values, and amounts with more precision than the currency
 * supports.
 */
export function toMinorUnits(amount: number, currency: string): number {
  if (!Number.isFinite(amount)) throw Errors.validation("Amount must be a finite number");
  if (amount < 0) throw Errors.validation("Amount must be >= 0");
  const digits = decimalDigits(currency);
  // Use the string form to avoid e.g. 12.34 * 100 = 1233.9999999999998.
  const [intPart, fracRaw = ""] = amount.toString().split(".");
  if (fracRaw.length > digits) {
    throw Errors.validation(
      `Amount ${amount} has more precision than ${currency} supports (${digits} decimal place(s))`,
    );
  }
  const frac = fracRaw.padEnd(digits, "0");
  const combined = `${intPart}${frac}`.replace(/^0+(?=\d)/u, "");
  const minor = Number(combined === "" ? "0" : combined);
  if (!Number.isSafeInteger(minor)) {
    throw Errors.validation(`Amount ${amount} ${currency} is too large`);
  }
  return minor;
}

/** Convert integer minor units back to a major-unit number (for display only). */
export function fromMinorUnits(minor: number, currency: string): number {
  if (!Number.isInteger(minor)) throw Errors.validation("Minor units must be an integer");
  return minor / minorUnitsPer(currency);
}

/** Format integer minor units as a fixed-precision major-unit string. */
export function formatMinor(minor: number, currency: string): string {
  const digits = decimalDigits(currency);
  return (minor / minorUnitsPer(currency)).toFixed(digits);
}

/** Parse an integer minor-unit string from Meta (e.g. "5000"); undefined if absent. */
export function parseMinorString(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim();
  if (!/^\d+$/u.test(s)) return undefined;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : undefined;
}
