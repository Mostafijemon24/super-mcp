import { createSign } from "node:crypto";

/**
 * Minimal RS256 JSON Web Token signer for GitHub App authentication (§4).
 *
 * GitHub App authentication requires a short-lived JWT signed with the App's RSA
 * private key (RS256), carrying `iss` (the App/client id), `iat`, and `exp`
 * (<= 10 minutes). This JWT is used ONLY to mint installation access tokens — it
 * is never a tenant credential and is never persisted. We implement the narrow
 * RS256 case with `node:crypto` to avoid adding a JWT dependency.
 *
 * The private key is PROVIDER configuration (`GITHUB_APP_PRIVATE_KEY`), never a
 * per-tenant secret, and is never logged.
 */

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

export interface AppJwtInput {
  /** The GitHub App id or client id (JWT `iss`). */
  readonly appId: string;
  /** The App's RSA private key in PEM form (PKCS#1 or PKCS#8). */
  readonly privateKeyPem: string;
  /** Token lifetime in seconds (GitHub max 600). Defaults to 540 (9 min). */
  readonly expiresInSeconds?: number;
  /** Clock to allow deterministic tests. Defaults to Date.now. */
  readonly now?: () => number;
}

/**
 * Create a signed GitHub App JWT. `iat` is backdated 60s to tolerate clock drift
 * (per GitHub's own guidance) and `exp` is capped at 10 minutes.
 */
export function createAppJwt(input: AppJwtInput): string {
  const nowSec = Math.floor((input.now?.() ?? Date.now()) / 1000);
  const lifetime = Math.min(input.expiresInSeconds ?? 540, 600);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iat: nowSec - 60,
    exp: nowSec + lifetime,
    iss: input.appId,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64url(signer.sign(input.privateKeyPem));
  return `${signingInput}.${signature}`;
}
