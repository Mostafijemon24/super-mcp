import { Errors } from "@super-mcp/core";

/**
 * Compare an authorization server's discovery document with the endpoints the
 * gateway was given. Field names only are reported on mismatch. Values are not
 * included, so an issuer hostname is not copied into the error.
 */
export interface OidcEndpointConfig {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
}

export interface OidcDiscoveryDocument {
  readonly issuer?: unknown;
  readonly authorization_endpoint?: unknown;
  readonly token_endpoint?: unknown;
  readonly jwks_uri?: unknown;
}

const PRIVATE_JWK_FIELDS = ["d", "p", "q", "dp", "dq", "qi", "k"] as const;

export function assertOidcDiscoveryMatches(
  expected: OidcEndpointConfig,
  document: OidcDiscoveryDocument,
): void {
  const fields: string[] = [];
  if (document.issuer !== expected.issuer) fields.push("issuer");
  if (document.authorization_endpoint !== expected.authorizationEndpoint) {
    fields.push("authorization_endpoint");
  }
  if (document.token_endpoint !== expected.tokenEndpoint) fields.push("token_endpoint");
  if (document.jwks_uri !== expected.jwksUri) fields.push("jwks_uri");
  if (fields.length > 0) {
    throw Errors.validation("AUTH_CONFIGURATION_MISMATCH", { fields });
  }
}

/** A remote JWKS document may contain public signature keys only. */
export function assertPublicJwks(document: unknown): void {
  if (typeof document !== "object" || document === null || !("keys" in document)) {
    throw Errors.validation("JWKS document has no keys");
  }
  const keys = document.keys;
  if (!Array.isArray(keys) || keys.length === 0) {
    throw Errors.validation("JWKS document has no keys");
  }
  for (const key of keys) {
    if (typeof key !== "object" || key === null) {
      throw Errors.validation("JWKS key is not an object");
    }
    const record = key as Record<string, unknown>;
    if (record.kty !== "RSA" && record.kty !== "EC" && record.kty !== "OKP") {
      throw Errors.validation("JWKS key type is not a public signature key");
    }
    if (record.use !== undefined && record.use !== "sig") {
      throw Errors.validation("JWKS key is not a signature key");
    }
    if (typeof record.kid !== "string" || record.kid.length === 0) {
      throw Errors.validation("JWKS key is missing kid");
    }
    for (const field of PRIVATE_JWK_FIELDS) {
      if (field in record) {
        throw Errors.validation("JWKS document contains private key material");
      }
    }
  }
}
