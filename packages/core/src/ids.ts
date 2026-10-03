import { randomBytes, randomUUID } from "node:crypto";

/** Generate a UUID v4. */
export function uuid(): string {
  return randomUUID();
}

/**
 * Generate a prefixed, URL-safe identifier, e.g. `conn_a1b2c3...`.
 * Prefixes make IDs self-describing in logs and audit trails.
 */
export function prefixedId(prefix: string, byteLength = 16): string {
  const raw = randomBytes(byteLength).toString("base64url");
  return `${prefix}_${raw}`;
}

/** A cryptographically-strong, URL-safe token (e.g. pairing / state tokens). */
export function secureToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}
