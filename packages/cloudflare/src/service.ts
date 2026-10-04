import { ConnectionStatus, Errors } from "@super-mcp/core";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import { CLOUD_CONSISTENCY, cloudResource } from "@super-mcp/cloud";
import type { Connection, ConnectionManager } from "@super-mcp/connections";
import type { CloudflareApiClient } from "./client.js";
import { resolveAccount, resolveZone } from "./resolvers.js";
import { CF_SCOPES, CLOUDFLARE_PROVIDER_ID, type CloudflareScope } from "./scopes.js";
import type { CfAccount, CfWorker, CfZone, CloudflareAccountContext } from "./types.js";

export interface CloudflareSelector {
  readonly connectionId?: string;
  readonly accountId?: string;
}

export interface CloudflareServiceDeps {
  readonly connections: ConnectionManager;
  readonly client: CloudflareApiClient;
  readonly authz?: AuthorizationService;
}

interface Opened {
  readonly connection: Connection;
  readonly account: CloudflareAccountContext;
  readonly token: string;
}

export class CloudflareService {
  private readonly authz: AuthorizationService;

  constructor(private readonly deps: CloudflareServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
  }

  async listConnections(principal: Principal) {
    const conns = await this.deps.connections.listAccounts(principal.organizationId, CLOUDFLARE_PROVIDER_ID);
    return conns.map((connection) => {
      const account = connection.account as CloudflareAccountContext | undefined;
      return {
        connectionId: connection.id,
        status: connection.status,
        accounts: (account?.accounts ?? []).map((item) => item.id),
      };
    });
  }

  async listAccounts(principal: Principal, selector: CloudflareSelector = {}) {
    const opened = await this.open(principal, selector, CF_SCOPES.ACCOUNTS_READ);
    return opened.account.accounts.map((account) => ({
      accountId: account.id,
      name: account.name,
      connectionId: opened.connection.id,
    }));
  }

  async testConnection(principal: Principal, selector: CloudflareSelector = {}) {
    const opened = await this.open(principal, selector, CF_SCOPES.CONNECTION_READ);
    const verified = await this.deps.client.verifyToken(opened.token);
    if (verified.status !== "active") throw Errors.connectionRevoked("Cloudflare API token is not active");
    return {
      status: verified.status,
      accountIds: opened.account.accounts.map((account) => account.id),
      ...(verified.requestId ? { requestId: verified.requestId } : {}),
      consistency: CLOUD_CONSISTENCY.OBSERVED,
    };
  }

  async listZones(principal: Principal, selector: CloudflareSelector = {}): Promise<CfZone[]> {
    const opened = await this.open(principal, selector, CF_SCOPES.ZONES_READ);
    const account = selector.accountId ? resolveAccount(opened.account.accounts, selector.accountId) : undefined;
    return opened.account.zones.filter((zone) => !account || zone.accountId === account.id);
  }

  async getZone(principal: Principal, selector: CloudflareSelector, zone: string) {
    const zones = await this.listZones(principal, selector);
    const found = resolveZone(zones, zone);
    return {
      ...found,
      resource: cloudResource({
        provider: "cloudflare",
        accountId: found.accountId ?? selector.accountId ?? "cloudflare",
        service: "zones",
        resourceType: "zone",
        resourceId: found.id,
      }),
    };
  }

  async listDnsRecords(principal: Principal, selector: CloudflareSelector, zone: string) {
    const opened = await this.open(principal, selector, CF_SCOPES.DNS_READ);
    const found = resolveZone(opened.account.zones, zone);
    const records = await this.deps.client.listDnsRecords(opened.token, found.id);
    return { zoneId: found.id, records };
  }

  async listWorkers(principal: Principal, selector: CloudflareSelector) {
    const opened = await this.open(principal, selector, CF_SCOPES.WORKERS_READ);
    const account = resolveAccount(opened.account.accounts, selector.accountId);
    return this.deps.client.listWorkers(opened.token, account.id);
  }

  async getWorker(principal: Principal, selector: CloudflareSelector, name: string) {
    const workers = await this.listWorkers(principal, selector);
    const matches = workers.filter((worker) => worker.name === name || worker.id === name);
    if (matches.length > 1) throw Errors.requiresInput("Multiple Cloudflare workers match", { candidates: matches.map((worker) => worker.id) });
    const found: CfWorker | undefined = matches[0];
    if (!found) throw Errors.notFound("Cloudflare worker not found");
    return {
      ...found,
      resource: cloudResource({
        provider: "cloudflare",
        accountId: selector.accountId ?? (await this.onlyAccount(principal, selector)).id,
        service: "workers",
        resourceType: "worker",
        resourceId: found.id,
      }),
    };
  }

  async listBuckets(principal: Principal, selector: CloudflareSelector) {
    const opened = await this.open(principal, selector, CF_SCOPES.R2_READ);
    const account = resolveAccount(opened.account.accounts, selector.accountId);
    return this.deps.client.listR2Buckets(opened.token, account.id);
  }

  async getBucket(principal: Principal, selector: CloudflareSelector, name: string) {
    const buckets = await this.listBuckets(principal, selector);
    const found = buckets.find((bucket) => bucket.name === name);
    if (!found) throw Errors.notFound("R2 bucket not found");
    return {
      ...found,
      resource: cloudResource({
        provider: "cloudflare",
        accountId: selector.accountId ?? (await this.onlyAccount(principal, selector)).id,
        service: "r2",
        resourceType: "bucket",
        resourceId: found.name,
      }),
    };
  }

  async sslStatus(principal: Principal, selector: CloudflareSelector, zone: string) {
    const opened = await this.open(principal, selector, CF_SCOPES.SSL_READ);
    const found = resolveZone(opened.account.zones, zone);
    const status = await this.deps.client.sslStatus(opened.token, found.id);
    return { ...status, zone: found.name, consistency: CLOUD_CONSISTENCY.OBSERVED };
  }

  async healthSummary(principal: Principal, selector: CloudflareSelector = {}) {
    const opened = await this.open(principal, selector, CF_SCOPES.HEALTH_READ);
    const verified = await this.deps.client.verifyToken(opened.token);
    return {
      tokenStatus: verified.status,
      accountCount: opened.account.accounts.length,
      zoneCount: opened.account.zones.length,
      sources: [
        { source: "tokens.verify", status: verified.status === "active" ? "ok" : "unavailable" },
        { source: "accounts.inventory", status: "ok", count: opened.account.accounts.length },
        { source: "zones.inventory", status: "ok", count: opened.account.zones.length },
      ],
      ...(verified.requestId ? { requestId: verified.requestId } : {}),
      consistency: CLOUD_CONSISTENCY.OBSERVED,
    };
  }

  private async onlyAccount(principal: Principal, selector: CloudflareSelector): Promise<CfAccount> {
    const opened = await this.open(principal, selector, CF_SCOPES.ACCOUNTS_READ);
    return resolveAccount(opened.account.accounts, selector.accountId);
  }

  private async open(principal: Principal, selector: CloudflareSelector, scope: CloudflareScope): Promise<Opened> {
    this.authz.requirePermission(principal, scope);
    const connection = await this.resolveConnection(principal, selector);
    if (!connection.scopes.includes(scope)) throw Errors.scopeRequired([scope]);
    const account = accountOf(connection);
    if (selector.accountId) resolveAccount(account.accounts, selector.accountId);
    const token = await this.deps.connections.getAccessToken(connection.id, principal.organizationId);
    return { connection, account, token };
  }

  private async requireConnection(principal: Principal, connectionId: string): Promise<Connection> {
    const connection = await this.deps.connections.getConnection(connectionId, principal.organizationId);
    if (!connection || connection.providerId !== CLOUDFLARE_PROVIDER_ID) throw Errors.notFound("Cloudflare connection not found");
    if (connection.status !== ConnectionStatus.CONNECTED) {
      throw Errors.connectionRequired(CLOUDFLARE_PROVIDER_ID, `Cloudflare connection is ${connection.status}`);
    }
    return connection;
  }

  private async resolveConnection(principal: Principal, selector: CloudflareSelector): Promise<Connection> {
    if (selector.connectionId) return this.requireConnection(principal, selector.connectionId);
    const conns = (await this.deps.connections.listAccounts(principal.organizationId, CLOUDFLARE_PROVIDER_ID)).filter(
      (connection) => connection.status === ConnectionStatus.CONNECTED,
    );
    if (conns.length === 0) throw Errors.connectionRequired(CLOUDFLARE_PROVIDER_ID, "No connected Cloudflare account");
    if (conns.length > 1) {
      throw Errors.requiresInput("Multiple Cloudflare connections exist; specify connectionId", {
        connectionIds: conns.map((connection) => connection.id),
      });
    }
    return conns[0]!;
  }
}

function accountOf(connection: Connection): CloudflareAccountContext {
  const account = connection.account as CloudflareAccountContext | undefined;
  if (!account?.accounts || !account.zones) throw Errors.validation("Cloudflare connection is missing account inventory");
  return account;
}
