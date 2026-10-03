import type { ConnectionStatus } from "@super-mcp/core";

/**
 * Universal connection abstraction (§8, §12).
 *
 * A `ConnectionProvider` encapsulates ALL provider-specific OAuth logic
 * (authorization, callback, token exchange, refresh, revocation, account &
 * profile discovery, health check). Provider-specific logic MUST NOT leak into
 * the Master Agent or orchestration core (§12, RULE 12).
 */

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly tokenType: string;
  /** Epoch seconds when the access token expires (0 if unknown). */
  readonly expiresAt: number;
  readonly scopes: readonly string[];
}

/** Read-only account/profile summary (§30). Keep to the minimum necessary. */
export interface ConnectionAccount {
  readonly accountId: string;
  readonly displayName?: string;
  readonly email?: string;
  readonly organization?: string;
}

export interface AuthorizationRedirect {
  readonly authorizationUrl: string;
  readonly state: string;
}

export interface BuildAuthorizationInput {
  readonly redirectUri: string;
  readonly scopes: readonly string[];
  readonly state: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: "S256";
  /** Hint to force account selection for multi-account (§29). */
  readonly loginHint?: string;
}

export interface ExchangeCodeInput {
  readonly code: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
}

export interface HealthResult {
  readonly status: ConnectionStatus;
  readonly checkedAt: string;
  readonly detail?: string;
}

export interface ConnectionProvider {
  readonly id: string;
  readonly displayName: string;
  readonly defaultScopes: readonly string[];

  buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect;
  exchangeCode(input: ExchangeCodeInput): Promise<TokenSet>;
  refresh(tokenSet: TokenSet): Promise<TokenSet>;
  revoke(tokenSet: TokenSet): Promise<void>;
  discoverAccount(tokenSet: TokenSet): Promise<ConnectionAccount>;
  /**
   * Perform a REAL authorized API operation to prove the connection works
   * (§33 — "Do not merely check that a token exists").
   */
  healthCheck(tokenSet: TokenSet): Promise<HealthResult>;
}

/** A persisted connection record (§65 — Connection entity). */
export interface Connection {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly providerId: string;
  readonly status: ConnectionStatus;
  readonly account?: ConnectionAccount;
  readonly scopes: readonly string[];
  /** Reference to the encrypted TokenSet in the CredentialVault. */
  readonly credentialId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastVerifiedAt?: string;
  readonly lastError?: string;
}

/** Transient authorization state, keyed by the opaque `state` value. */
export interface PendingAuthorization {
  readonly state: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly providerId: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly scopes: readonly string[];
  readonly createdAt: string;
  readonly expiresAt: string;
}
