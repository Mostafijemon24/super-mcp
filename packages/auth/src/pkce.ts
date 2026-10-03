import { createHash, randomBytes } from "node:crypto";

/**
 * PKCE (RFC 7636) — mandated by OAuth 2.1 for all authorization-code flows
 * (§14). Only the S256 challenge method is supported; `plain` is intentionally
 * omitted as it is discouraged.
 */
export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
}

/** code_verifier: 43–128 chars of unreserved URL-safe characters. */
export function generateCodeVerifier(byteLength = 32): string {
  // 32 bytes -> 43 base64url chars, within the RFC 7636 range.
  return randomBytes(byteLength).toString("base64url");
}

export function codeChallengeS256(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier).digest("base64url");
}

export function createPkcePair(): PkcePair {
  const codeVerifier = generateCodeVerifier();
  return {
    codeVerifier,
    codeChallenge: codeChallengeS256(codeVerifier),
    codeChallengeMethod: "S256",
  };
}

/** Verify a presented code_verifier against a stored S256 challenge. */
export function verifyPkce(codeVerifier: string, codeChallenge: string): boolean {
  return codeChallengeS256(codeVerifier) === codeChallenge;
}

/** Opaque anti-CSRF `state` value for the authorization request (§201). */
export function generateState(): string {
  return randomBytes(32).toString("base64url");
}

/** OIDC `nonce` value where ID tokens are used (§201). */
export function generateNonce(): string {
  return randomBytes(32).toString("base64url");
}
