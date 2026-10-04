import { createHash } from "node:crypto";
import { Errors } from "@super-mcp/core";

export const MAX_SCHEMA_BYTES = 32_000;
export const MAX_SCHEMA_DEPTH = 8;
export const MAX_PROPERTIES = 80;
export const MAX_ENUM = 40;
export const MAX_DESCRIPTION = 500;

export function boundText(value: string, max = MAX_DESCRIPTION): string {
  let cleaned = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31)) continue;
    cleaned += char;
  }
  return cleaned.replace(/\s+/gu, " ").trim().slice(0, max);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonical(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sortValue(item)]));
  }
  return value;
}

/** Reject schemas that can blow up discovery. External schemas stay untrusted data. */
export function assertSchemaSafe(schema: unknown): Record<string, unknown> {
  const text = JSON.stringify(schema);
  if (!text || text.length > MAX_SCHEMA_BYTES) throw Errors.validation("External tool schema is too large");
  walk(schema, 0, new Set());
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw Errors.validation("External tool schema is invalid");
  return schema as Record<string, unknown>;
}

function walk(value: unknown, depth: number, seen: Set<unknown>): void {
  if (depth > MAX_SCHEMA_DEPTH) throw Errors.validation("External tool schema is too deep");
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) throw Errors.validation("External tool schema is recursive");
  seen.add(value);
  if (Array.isArray(value)) {
    if (value.length > MAX_ENUM) throw Errors.validation("External tool schema enum is too large");
    for (const item of value) walk(item, depth + 1, seen);
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.$ref === "string") throw Errors.validation("External tool schema references are not accepted");
  const keys = Object.keys(record);
  if (keys.length > MAX_PROPERTIES) throw Errors.validation("External tool schema has too many properties");
  if (Array.isArray(record.enum) && record.enum.length > MAX_ENUM) throw Errors.validation("External tool schema enum is too large");
  for (const key of keys) walk(record[key], depth + 1, seen);
}

export function schemaHash(schema: unknown): string {
  return sha256(canonical(schema));
}

/** Structural check for a discovered output schema. External output stays untrusted either way. */
export function assertOutputMatches(schema: unknown, value: unknown): void {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return;
  const record = schema as Record<string, unknown>;
  if (record.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Errors.mcpOutputInvalid();
    const required = Array.isArray(record.required) ? record.required.filter((item): item is string => typeof item === "string") : [];
    const output = value as Record<string, unknown>;
    for (const key of required) {
      if (output[key] === undefined) throw Errors.mcpOutputInvalid();
    }
  }
  if (record.type === "array" && !Array.isArray(value)) throw Errors.mcpOutputInvalid();
}

const IDENTITY_FIELDS = new Set(["organizationId", "actorId", "approvalId", "connectionId", "approved", "policy"]);

export function assertCallerArguments(args: Record<string, unknown>): Record<string, unknown> {
  const text = JSON.stringify(args);
  if (text.length > MAX_SCHEMA_BYTES) throw Errors.validation("External tool arguments are too large");
  walk(args, 0, new Set());
  for (const field of IDENTITY_FIELDS) {
    if (args[field] !== undefined) throw Errors.blocked("External tool arguments cannot set Super MCP identity or policy");
  }
  return args;
}
