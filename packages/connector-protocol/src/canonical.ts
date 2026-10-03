import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { REQUEST_DOMAIN, RESPONSE_DOMAIN } from "./constants.js";

/** sha256 hex digest of a raw body (string or bytes). */
export function sha256Hex(body: string | Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

/** HMAC-SHA256 over a canonical string, returned base64url (no padding). */
export function hmacSign(secret: string, canonical: string): string {
  return createHmac("sha256", secret).update(canonical, "utf8").digest("base64url");
}

/** Cryptographically-random nonce (base64url). */
export function generateNonce(bytes = 18): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * Constant-time string comparison. Returns false (never throws) on length
 * mismatch or malformed input, so callers cannot distinguish failure modes by
 * timing.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) {
    // Compare against self to keep timing uniform, then return false.
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

export interface RequestCanonicalParts {
  readonly version: string;
  readonly method: string;
  readonly path: string;
  readonly connectionId: string;
  readonly timestamp: number;
  readonly nonce: string;
  readonly bodyHash: string;
}

/**
 * Canonical string for a request. Order and separators are fixed and MUST be
 * reproduced byte-for-byte by the PHP connector. Newline-delimited so no field
 * can smuggle a delimiter (fields here are constrained charsets).
 */
export function buildRequestCanonical(p: RequestCanonicalParts): string {
  return [
    REQUEST_DOMAIN,
    p.version,
    p.method.toUpperCase(),
    p.path,
    p.connectionId,
    String(p.timestamp),
    p.nonce,
    p.bodyHash,
  ].join("\n");
}

export interface ResponseCanonicalParts {
  readonly version: string;
  readonly connectionId: string;
  readonly timestamp: number;
  /** Nonce from the originating request — binds the response to it. */
  readonly requestNonce: string;
  readonly status: number;
  readonly bodyHash: string;
}

export function buildResponseCanonical(p: ResponseCanonicalParts): string {
  return [
    RESPONSE_DOMAIN,
    p.version,
    p.connectionId,
    String(p.timestamp),
    p.requestNonce,
    String(p.status),
    p.bodyHash,
  ].join("\n");
}
