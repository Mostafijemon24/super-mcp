import { AppError, ConnectionStatus, Errors } from "@super-mcp/core";
import type {
  AuthorizationRedirect,
  BuildAuthorizationInput,
  ConnectionProvider,
  ExchangeCodeInput,
  HealthResult,
  TokenSet,
} from "@super-mcp/connections";
import type { ProviderDefinition } from "@super-mcp/registry";
import type { CloudflareApiClient } from "./client.js";
import { CF_SCOPES, CLOUDFLARE_PROVIDER_ID } from "./scopes.js";
import type { CloudflareAccountContext, CloudflareStoredToken } from "./types.js";

export const cloudflareProvider: ProviderDefinition = {
  id: CLOUDFLARE_PROVIDER_ID,
  name: "Cloudflare",
  version: "1.0.0",
  category: "CLOUD",
  capabilities: Object.values(CF_SCOPES),
  requiredCredentials: ["cloudflare-api-token"],
  documentation: "docs/CLOUDFLARE.md",
};

/**
 * Account API token connection. The token is vaulted. Account and zone ids are
 * inventory, not secrets. The global API key is not accepted: requests use
 * Authorization: Bearer only.
 */
export class CloudflareTokenProvider implements ConnectionProvider {
  readonly id = CLOUDFLARE_PROVIDER_ID;
  readonly displayName = "Cloudflare";
  readonly defaultScopes = Object.values(CF_SCOPES);

  constructor(private readonly client: CloudflareApiClient) {}

  buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect {
    const url = new URL("https://dash.cloudflare.com/profile/api-tokens");
    url.searchParams.set("state", input.state);
    return { authorizationUrl: url.toString(), state: input.state };
  }

  async exchangeCode(input: ExchangeCodeInput): Promise<CloudflareStoredToken> {
    const token = input.code.trim();
    if (token.length < 20 || /[\r\n]/u.test(token) || token.toLowerCase().startsWith("global ")) {
      throw Errors.validation("Cloudflare connection requires an API token");
    }
    const verified = await this.client.verifyToken(token);
    if (verified.status !== "active") throw Errors.connectionRevoked("Cloudflare API token is not active");
    const accounts = await this.client.listAccounts(token);
    const zones = await this.client.listZones(token);
    const scopes = new Set<string>([CF_SCOPES.CONNECTION_READ, CF_SCOPES.HEALTH_READ, CF_SCOPES.ACCOUNTS_READ, CF_SCOPES.ZONES_READ]);
    if (accounts[0]) {
      await this.probe(scopes, CF_SCOPES.WORKERS_READ, () => this.client.listWorkers(token, accounts[0]!.id));
      await this.probe(scopes, CF_SCOPES.R2_READ, () => this.client.listR2Buckets(token, accounts[0]!.id));
    }
    if (zones[0]) {
      await this.probe(scopes, CF_SCOPES.DNS_READ, () => this.client.listDnsRecords(token, zones[0]!.id));
      await this.probe(scopes, CF_SCOPES.SSL_READ, () => this.client.sslStatus(token, zones[0]!.id));
    }
    return {
      accessToken: token,
      tokenType: "bearer",
      expiresAt: 0,
      scopes: [...scopes],
      accounts,
      zones,
    };
  }

  async refresh(tokenSet: TokenSet): Promise<TokenSet> {
    return tokenSet;
  }

  async revoke(_tokenSet: TokenSet): Promise<void> {
    // Disconnect deletes the vault record. Token revocation in Cloudflare is a
    // non-goal for this phase.
  }

  async discoverAccount(tokenSet: TokenSet): Promise<CloudflareAccountContext> {
    const stored = tokenSet as CloudflareStoredToken;
    const accounts = stored.accounts ?? [];
    return {
      accountId: accounts.length === 1 ? accounts[0]!.id : "multiple",
      ...(accounts.length === 1 ? { displayName: accounts[0]!.name } : {}),
      accounts,
      zones: stored.zones ?? [],
    };
  }

  async healthCheck(tokenSet: TokenSet): Promise<HealthResult> {
    const verified = await this.client.verifyToken(tokenSet.accessToken);
    if (verified.status !== "active") {
      return { status: ConnectionStatus.REVOKED, checkedAt: new Date().toISOString(), detail: verified.status };
    }
    return { status: ConnectionStatus.CONNECTED, checkedAt: new Date().toISOString() };
  }

  private async probe(scopes: Set<string>, scope: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
      scopes.add(scope);
    } catch (error) {
      if (error instanceof AppError && (error.code === "SCOPE_REQUIRED" || error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) {
        return;
      }
      throw error;
    }
  }
}
