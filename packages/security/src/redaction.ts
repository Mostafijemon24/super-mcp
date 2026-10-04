/**
 * Secret redaction (§70).
 *
 * Deep-redacts sensitive values from arbitrary objects before they reach logs,
 * audit records, MCP responses, or AI context. Redaction happens by (a) key
 * name matching and (b) value pattern matching (e.g. bearer tokens, JWTs).
 */

const DEFAULT_SENSITIVE_KEYS = [
  "password",
  "passwd",
  "secret",
  "token",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "idtoken",
  "id_token",
  "apikey",
  "api_key",
  "authorization",
  "cookie",
  "set-cookie",
  "sessionid",
  "session_id",
  "privatekey",
  "private_key",
  "client_secret",
  "clientsecret",
  "code_verifier",
  "pairingtoken",
  "pairing_token",
  "sessiontoken",
  "session_token",
  "secretaccesskey",
  "secret_access_key",
  "accesskeyid",
  "access_key_id",
  "externalid",
  "external_id",
];

const REDACTED = "[REDACTED]";

// Value patterns that look like credentials even under a non-sensitive key.
const VALUE_PATTERNS: RegExp[] = [
  /^Bearer\s+[A-Za-z0-9._~+/-]+=*$/i, // Authorization: Bearer ...
  /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, // JWT
  /^(sk|pk|rk)-[A-Za-z0-9]{16,}$/, // common provider key prefixes
  /^gh[pousr]_[A-Za-z0-9]{20,}$/, // GitHub tokens
  /^AKIA[0-9A-Z]{16}$/, // AWS long-lived access key id
  /^ASIA[0-9A-Z]{16}$/, // AWS temporary access key id
  /^cfat_[A-Za-z0-9_-]{10,}$/, // Cloudflare account API token
];

export interface RedactorOptions {
  readonly sensitiveKeys?: readonly string[];
  readonly maxDepth?: number;
}

export function createRedactor(options: RedactorOptions = {}): (value: unknown) => unknown {
  const keys = new Set(
    [...DEFAULT_SENSITIVE_KEYS, ...(options.sensitiveKeys ?? [])].map((k) => k.toLowerCase()),
  );
  const maxDepth = options.maxDepth ?? 8;

  function redactString(s: string): string {
    return VALUE_PATTERNS.some((re) => re.test(s)) ? REDACTED : s;
  }

  function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
    if (depth > maxDepth) return "[TRUNCATED]";
    if (value === null || value === undefined) return value;
    if (typeof value === "string") return redactString(value);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "bigint") return value.toString();

    if (Array.isArray(value)) {
      return value.map((item) => walk(item, depth + 1, seen));
    }

    if (value instanceof Error) {
      return { name: value.name, message: value.message };
    }

    if (typeof value === "object") {
      if (seen.has(value)) return "[CIRCULAR]";
      seen.add(value);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = keys.has(k.toLowerCase()) ? REDACTED : walk(v, depth + 1, seen);
      }
      return out;
    }

    return String(value);
  }

  return (value: unknown) => walk(value, 0, new WeakSet());
}

/** A ready-to-use default redactor. */
export const redact = createRedactor();
