import { ConnectionStatus, Errors, prefixedId } from "@super-mcp/core";
import { createPkcePair, generateState } from "@super-mcp/auth";
import type { CredentialVault } from "@super-mcp/security";
import type {
  ConnectionStore,
  PendingAuthorizationStore,
} from "./store.js";
import type {
  Connection,
  ConnectionProvider,
  PendingAuthorization,
  TokenSet,
} from "./types.js";

const PENDING_TTL_MS = 10 * 60 * 1000; // 10 minutes
const REFRESH_SKEW_SEC = 60; // refresh a minute before expiry

export interface ConnectionManagerDeps {
  readonly connections: ConnectionStore;
  readonly pending: PendingAuthorizationStore;
  readonly vault: CredentialVault;
  readonly defaultRedirectUri: string;
}

export interface BeginConnectionInput {
  readonly providerId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly scopes?: readonly string[];
  readonly redirectUri?: string;
  readonly loginHint?: string;
}

export interface BeginConnectionResult {
  readonly authorizationUrl: string;
  readonly state: string;
}

export interface CompleteConnectionInput {
  readonly state: string;
  readonly code: string;
}

/**
 * ConnectionManager — the heart of the first-class connection subsystem (§8).
 *
 * Orchestrates the one-click OAuth 2.1 + PKCE flow, encrypted token storage,
 * multi-account support (§29), connection health (§32–33), refresh/rotation
 * (§36), and revocation/disconnect (§37–38). All provider-specific logic lives
 * behind the `ConnectionProvider` abstraction.
 */
export class ConnectionManager {
  private readonly providers = new Map<string, ConnectionProvider>();

  constructor(private readonly deps: ConnectionManagerDeps) {}

  registerProvider(provider: ConnectionProvider): void {
    this.providers.set(provider.id, provider);
  }

  listProviders(): ConnectionProvider[] {
    return [...this.providers.values()];
  }

  private getProvider(providerId: string): ConnectionProvider {
    const p = this.providers.get(providerId);
    if (!p) throw Errors.notFound(`Unknown connection provider: ${providerId}`);
    return p;
  }

  /** Step 1 — start the one-click authorization flow (§9). */
  async beginConnection(input: BeginConnectionInput): Promise<BeginConnectionResult> {
    const provider = this.getProvider(input.providerId);
    const scopes = input.scopes ?? provider.defaultScopes;
    const redirectUri = input.redirectUri ?? this.deps.defaultRedirectUri;
    const pkce = createPkcePair();
    const state = generateState();

    const pending: PendingAuthorization = {
      state,
      organizationId: input.organizationId,
      userId: input.userId,
      providerId: input.providerId,
      codeVerifier: pkce.codeVerifier,
      redirectUri,
      scopes,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + PENDING_TTL_MS).toISOString(),
    };
    await this.deps.pending.put(pending);

    const { authorizationUrl } = provider.buildAuthorizationUrl({
      redirectUri,
      scopes,
      state,
      codeChallenge: pkce.codeChallenge,
      codeChallengeMethod: "S256",
      ...(input.loginHint ? { loginHint: input.loginHint } : {}),
    });

    return { authorizationUrl, state };
  }

  /** Step 2 — handle the OAuth callback, exchange code, persist connection. */
  async completeConnection(input: CompleteConnectionInput): Promise<Connection> {
    const pending = await this.deps.pending.take(input.state);
    if (!pending) {
      throw Errors.validation("Unknown or already-used authorization state");
    }
    if (new Date(pending.expiresAt).getTime() < Date.now()) {
      throw Errors.validation("Authorization request expired; please reconnect");
    }

    const provider = this.getProvider(pending.providerId);
    const tokenSet = await provider.exchangeCode({
      code: input.code,
      redirectUri: pending.redirectUri,
      codeVerifier: pending.codeVerifier,
    });

    const account = await provider.discoverAccount(tokenSet);

    const connectionId = prefixedId("conn");
    const credentialId = await this.persistTokens(
      connectionId,
      pending.organizationId,
      tokenSet,
    );

    const now = new Date().toISOString();
    const connection: Connection = {
      id: connectionId,
      organizationId: pending.organizationId,
      userId: pending.userId,
      providerId: pending.providerId,
      status: ConnectionStatus.CONNECTED,
      account,
      scopes: tokenSet.scopes.length > 0 ? tokenSet.scopes : pending.scopes,
      credentialId,
      createdAt: now,
      updatedAt: now,
      lastVerifiedAt: now,
    };
    await this.deps.connections.create(connection);
    return connection;
  }

  async listConnections(organizationId: string): Promise<Connection[]> {
    return this.deps.connections.listByOrganization(organizationId);
  }

  /** Multi-account listing for a single provider (§29, §31). */
  async listAccounts(organizationId: string, providerId: string): Promise<Connection[]> {
    return this.deps.connections.listByProvider(organizationId, providerId);
  }

  async getConnection(id: string, organizationId: string): Promise<Connection | undefined> {
    return this.deps.connections.get(id, organizationId);
  }

  /**
   * Persist provider-specific account context (e.g. the Google Ads MCC/customer
   * hierarchy and selected customer) onto the connection's `account`. The
   * organization is derived from the verified connection, never from caller input.
   */
  async updateAccount(
    id: string,
    organizationId: string,
    account: Connection["account"],
  ): Promise<Connection> {
    const connection = await this.requireConnection(id, organizationId);
    const updated: Connection = {
      ...connection,
      ...(account ? { account } : {}),
      updatedAt: new Date().toISOString(),
    };
    await this.deps.connections.update(updated);
    return updated;
  }

  /** §33 — perform a REAL authorized operation to verify the connection. */
  async testConnection(id: string, organizationId: string): Promise<Connection> {
    const connection = await this.requireConnection(id, organizationId);
    const provider = this.getProvider(connection.providerId);
    const tokenSet = await this.loadTokens(connection);

    try {
      const health = await provider.healthCheck(tokenSet);
      return this.updateStatus(connection, {
        status: health.status,
        lastVerifiedAt: health.checkedAt,
        lastError: health.status === ConnectionStatus.CONNECTED ? undefined : health.detail,
      });
    } catch (e) {
      return this.updateStatus(connection, {
        status: ConnectionStatus.ERROR,
        lastError: e instanceof Error ? e.message : "health check failed",
      });
    }
  }

  /** §28, §36 — refresh tokens, rotating the stored credential. */
  async refreshConnection(id: string, organizationId: string): Promise<Connection> {
    const connection = await this.requireConnection(id, organizationId);
    const provider = this.getProvider(connection.providerId);
    const tokenSet = await this.loadTokens(connection);
    const refreshed = await provider.refresh(tokenSet);
    await this.rotateTokens(connection, refreshed);
    return this.updateStatus(connection, {
      status: ConnectionStatus.CONNECTED,
      scopes: refreshed.scopes.length > 0 ? refreshed.scopes : connection.scopes,
    });
  }

  /** Return a valid access token, transparently refreshing if near expiry. */
  async getAccessToken(id: string, organizationId: string): Promise<string> {
    const connection = await this.requireConnection(id, organizationId);
    const provider = this.getProvider(connection.providerId);
    let tokenSet = await this.loadTokens(connection);
    const now = Math.floor(Date.now() / 1000);
    if (tokenSet.expiresAt > 0 && tokenSet.expiresAt - REFRESH_SKEW_SEC <= now) {
      tokenSet = await provider.refresh(tokenSet);
      await this.rotateTokens(connection, tokenSet);
    }
    return tokenSet.accessToken;
  }

  /** §37, §38 — revoke upstream, delete credential, remove connection state. */
  async disconnect(id: string, organizationId: string): Promise<void> {
    const connection = await this.requireConnection(id, organizationId);
    const provider = this.getProvider(connection.providerId);

    try {
      const tokenSet = await this.loadTokens(connection);
      await provider.revoke(tokenSet);
    } catch {
      // Revocation is best-effort; we still remove local state so the
      // connection cannot be used again (§38).
    }

    if (connection.credentialId) {
      await this.deps.vault.destroy(connection.credentialId, organizationId);
    }
    await this.deps.connections.delete(id, organizationId);
  }

  // ── internals ────────────────────────────────────────────────────────────

  private async requireConnection(id: string, organizationId: string): Promise<Connection> {
    const c = await this.deps.connections.get(id, organizationId);
    if (!c) throw Errors.notFound(`Connection not found: ${id}`);
    return c;
  }

  private async persistTokens(
    connectionId: string,
    organizationId: string,
    tokenSet: TokenSet,
  ): Promise<string> {
    return this.deps.vault.store_({
      organizationId,
      ref: `connection:${connectionId}`,
      secret: JSON.stringify(tokenSet),
    });
  }

  private async rotateTokens(connection: Connection, tokenSet: TokenSet): Promise<void> {
    if (!connection.credentialId) {
      throw Errors.internal("Connection has no stored credential to rotate");
    }
    const ok = await this.deps.vault.rotate(
      connection.credentialId,
      connection.organizationId,
      JSON.stringify(tokenSet),
    );
    if (!ok) throw Errors.internal("Failed to rotate connection credential");
  }

  private async loadTokens(connection: Connection): Promise<TokenSet> {
    if (!connection.credentialId) {
      throw Errors.reauthRequired("Connection has no stored credential");
    }
    const raw = await this.deps.vault.reveal(connection.credentialId, connection.organizationId);
    if (!raw) throw Errors.reauthRequired("Stored credential unavailable; reconnect required");
    return JSON.parse(raw) as TokenSet;
  }

  private async updateStatus(
    connection: Connection,
    patch: Partial<Pick<Connection, "status" | "lastVerifiedAt" | "lastError" | "scopes">>,
  ): Promise<Connection> {
    const updated: Connection = {
      ...connection,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await this.deps.connections.update(updated);
    return updated;
  }
}
