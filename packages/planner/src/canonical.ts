import { createHash } from "node:crypto";
import { Errors } from "@super-mcp/core";

const TEMPLATE = /\{\{|\beval\s*\(|\bexec\s*\(|\bshell\s*\(/iu;
const DANGEROUS_KEY = new Set(["__proto__", "constructor", "prototype"]);

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonical(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

export function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (DANGEROUS_KEY.has(key)) throw Errors.planInvalid("Plan data contains an unsafe key");
  }
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, sortValue(record[key])]));
}

export function assertSafeData(value: unknown, depth = 0): void {
  if (depth > 8) throw Errors.planInvalid("Plan data is too deep");
  if (typeof value === "string") {
    if (value.length > 2_000) throw Errors.planInvalid("Plan value is too long");
    if (TEMPLATE.test(value)) throw Errors.planInvalid("Plan values cannot contain executable templates");
    return;
  }
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    if (value.length > 40) throw Errors.planInvalid("Plan list is too large");
    for (const item of value) assertSafeData(item, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length > 40) throw Errors.planInvalid("Plan object is too large");
  for (const key of keys) {
    if (DANGEROUS_KEY.has(key)) throw Errors.planInvalid("Plan data contains an unsafe key");
    assertSafeData(record[key], depth + 1);
  }
}

export function boundSummary(value: string): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, 160);
}

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") {
    if (typeof value === "string" && /sk-|bearer\s+/iu.test(value)) return "[redacted]";
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = /token|secret|password|authorization|api[-_]?key|cookie/iu.test(key) ? "[redacted]" : redact(item);
  }
  return out;
}
