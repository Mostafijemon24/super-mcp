import { Errors } from "@super-mcp/core";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

/**
 * Access-token verification for the MCP Resource Server (§18).
 *
 * The MCP server NEVER issues tokens; it only validates them. Validation covers
 * signature (via the authorization server's JWKS), issuer, audience/resource,
 * expiry, and extracts scopes + tenant context.
 */
export interface AccessTokenClaims {
  readonly subject: string;
  readonly issuer: string;
  readonly audience: readonly string[];
  readonly scopes: readonly string[];
  readonly organizationId?: string;
  readonly accountId?: string;
  readonly clientId?: string;
  readonly expiresAt: number;
  readonly raw: JWTPayload;
}

type KeyInput = Parameters<typeof jwtVerify>[1];

export interface TokenVerifierConfig {
  readonly issuer: string;
  /** Expected audience / MCP resource identifier (RFC 8707). */
  readonly resource: string;
  /** Remote JWKS endpoint. Mutually exclusive with `key`. */
  readonly jwksUri?: string;
  /** Explicit key (used in tests / symmetric dev setups). */
  readonly key?: KeyInput;
  /** Clock tolerance in seconds for exp/nbf checks. */
  readonly clockToleranceSec?: number;
}

function parseScopes(payload: JWTPayload): string[] {
  if (typeof payload.scope === "string") {
    return payload.scope.split(/\s+/).filter(Boolean);
  }
  if (Array.isArray(payload.scp)) {
    return payload.scp.filter((s): s is string => typeof s === "string");
  }
  return [];
}

function strClaim(payload: JWTPayload, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = payload[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

export class TokenVerifier {
  private readonly key: KeyInput;

  constructor(private readonly config: TokenVerifierConfig) {
    if (config.key) {
      this.key = config.key;
    } else if (config.jwksUri) {
      this.key = createRemoteJWKSet(new URL(config.jwksUri));
    } else {
      throw Errors.internal("TokenVerifier requires either `jwksUri` or `key`");
    }
  }

  async verify(token: string): Promise<AccessTokenClaims> {
    let payload: JWTPayload;
    try {
      const result = await jwtVerify(token, this.key, {
        issuer: this.config.issuer,
        audience: this.config.resource,
        clockTolerance: this.config.clockToleranceSec ?? 5,
      });
      payload = result.payload;
    } catch (cause) {
      throw Errors.unauthenticated("Access token validation failed", {
        details: { reason: cause instanceof Error ? cause.message : "unknown" },
      });
    }

    if (!payload.sub) {
      throw Errors.unauthenticated("Access token missing subject");
    }

    const audience = Array.isArray(payload.aud)
      ? payload.aud
      : payload.aud
        ? [payload.aud]
        : [];

    return {
      subject: payload.sub,
      issuer: payload.iss ?? this.config.issuer,
      audience,
      scopes: parseScopes(payload),
      organizationId: strClaim(payload, "organization_id", "org_id", "org"),
      accountId: strClaim(payload, "account_id", "acct"),
      clientId: strClaim(payload, "client_id", "azp"),
      expiresAt: payload.exp ?? 0,
      raw: payload,
    };
  }
}

/** Enforce that a token carries all required scopes, else throw SCOPE_REQUIRED. */
export function requireScopes(
  claims: AccessTokenClaims,
  required: readonly string[],
): void {
  const have = new Set(claims.scopes);
  const missing = required.filter((s) => !have.has(s));
  if (missing.length > 0) {
    throw Errors.scopeRequired(missing);
  }
}
