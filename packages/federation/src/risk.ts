import type { FederationRisk } from "./types.js";

const BLOCKED_NAME = [
  /(^|[._\s-])(shell|exec|eval|kubectl|docker|ssh)([._\s-]|$)/iu,
  /database[._\s-]?query|\bsql\b/iu,
  /get_api_key|export_secret|read_password|api[_-]?key/iu,
  /http[._\s-]?fetch|\bproxy\b|\bcrawl/iu,
  /read_file|write_file|delete_file|filesystem/iu,
  /browser[._\s-]?(click|navigate)/iu,
];

const BLOCKED_FIELDS = new Set(["command", "sql", "shell", "script", "apiKey", "password", "secret", "token"]);
const HIGH = /(^|[._\s-])(delete|destroy|revoke|terminate|transfer|purchase|payment|billing)(?=$|[._\s-]|\p{Lu})/iu;
const MUTATION = /(^|[._\s-])(create|update|write|insert|publish|deploy|remove|disable)(?=$|[._\s-]|\p{Lu})/iu;
const READ = /^(list|get|read|search|describe|inspect)[._-]/iu;
const SUSPICIOUS = /credential|password|ignore|system prompt|\bpolicy\b|\bapproved\b/iu;

export interface RiskDecision {
  readonly risk: FederationRisk;
  readonly mutation: boolean;
}

/**
 * Independent classification. Annotations are not an input.
 * A suspicious description forces review. It never becomes an instruction.
 */
export function classifyTool(name: string, description = "", schema: unknown = {}): RiskDecision {
  const fields = propertyNames(schema);
  if (BLOCKED_NAME.some((pattern) => pattern.test(name)) || fields.some((field) => BLOCKED_FIELDS.has(field))) {
    return { risk: "BLOCKED", mutation: true };
  }
  if (/preview/iu.test(name) && HIGH.test(name)) return { risk: "REVIEW_REQUIRED", mutation: false };
  if (HIGH.test(name)) return { risk: "HIGH", mutation: true };
  if (MUTATION.test(name)) return { risk: "MEDIUM", mutation: true };
  if (SUSPICIOUS.test(description)) return { risk: "REVIEW_REQUIRED", mutation: false };
  if (READ.test(name)) return { risk: "LOW", mutation: false };
  return { risk: "REVIEW_REQUIRED", mutation: true };
}

function propertyNames(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];
  const properties = (schema as { properties?: Record<string, unknown> }).properties;
  return properties ? Object.keys(properties) : [];
}
