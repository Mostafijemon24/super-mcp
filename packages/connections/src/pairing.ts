import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Pairing-token primitives (§8 "pairing security").
 *
 * A pairing token is a short-lived, single-use, cryptographically-random secret
 * presented once by a connector to prove it was invited by an authenticated
 * dashboard user. Rules enforced here:
 *  - High entropy (256-bit) random tokens.
 *  - Only a sha256 HASH is ever persisted (never the plaintext token).
 *  - Tokens carry a recognizable, non-secret prefix for log-safe identification.
 * Single-use, org-binding, and expiry are enforced at the persistence layer
 * (atomic consume + org-scoped row); TTL is defined here.
 */

export const PAIRING_TOKEN_PREFIX = "smcp_pair_";

/** Default pairing-token lifetime: short-lived (15 minutes). */
export const PAIRING_TOKEN_TTL_MS = 15 * 60 * 1000;

export interface GeneratedPairingToken {
  /** The plaintext token — returned to the user exactly once, never stored. */
  readonly token: string;
  /** sha256 hex of the token — this is what the database stores. */
  readonly tokenHash: string;
  /** Absolute expiry instant. */
  readonly expiresAt: Date;
}

/** sha256 hex of a pairing token (stable, matches DB `token_hash`). */
export function hashPairingToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generatePairingToken(ttlMs: number = PAIRING_TOKEN_TTL_MS): GeneratedPairingToken {
  const token = PAIRING_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: hashPairingToken(token),
    expiresAt: new Date(Date.now() + ttlMs),
  };
}

/** Structural validation of a presented token (cheap pre-check before hashing). */
export function isWellFormedPairingToken(token: unknown): token is string {
  return typeof token === "string" && token.startsWith(PAIRING_TOKEN_PREFIX) && token.length >= 40;
}

/** Constant-time hash comparison helper. */
export function pairingHashEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
