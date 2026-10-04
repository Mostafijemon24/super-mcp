import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import { FORBIDDEN_CLOUD_TOOL_IDS } from "@super-mcp/cloud";
import { ConnectionStatus } from "@super-mcp/core";
import {
  ConnectionManager,
  InMemoryConnectionStore,
  InMemoryPendingAuthorizationStore,
  type Connection,
} from "@super-mcp/connections";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
} from "@super-mcp/registry";
import { CredentialVault, EnvelopeCipher, InMemoryVaultStore } from "@super-mcp/security";
import { CloudflareApiClient, type CloudflareHttpRequest, type CloudflareTransport } from "./client.js";
import { cloudflareProvider, CloudflareTokenProvider } from "./provider.js";
import { CloudflareService } from "./service.js";
import { CF_SCOPES, CLOUDFLARE_PROVIDER_ID } from "./scopes.js";
import { createCloudflareTools } from "./tools.js";
import type { CloudflareAccountContext } from "./types.js";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const TOKEN = "cfat_0123456789abcdefTOKENVALUE";
const ACCOUNT = "a".repeat(32);
const ZONE_A = "b".repeat(32);
const ZONE_B = "c".repeat(32);

class Router implements CloudflareTransport {
  urls: string[] = [];
  verifyStatus = 200;
  async send(req: CloudflareHttpRequest) {
    this.urls.push(req.url);
    if (req.url.includes("/user/tokens/verify")) {
      return { status: this.verifyStatus, headers: { "cf-ray": "ray" }, body: JSON.stringify({ result: { status: "active" } }) };
    }
    if (req.url.includes("/dns_records")) {
      return { status: 200, headers: {}, body: JSON.stringify({ result: [{ id: "rec1", type: "A", name: "example.com", content: "192.0.2.1", ttl: 300, proxied: true }] }) };
    }
    if (req.url.includes("/workers/scripts")) {
      return { status: 200, headers: {}, body: JSON.stringify({ result: [{ id: "w1", name: "api" }] }) };
    }
    if (req.url.includes("/r2/buckets")) {
      return { status: 200, headers: {}, body: JSON.stringify({ result: { buckets: [{ name: "assets", location: "enam" }] } }) };
    }
    if (req.url.includes("/settings/ssl")) {
      return { status: 200, headers: {}, body: JSON.stringify({ result: { value: "strict" } }) };
    }
    if (req.url.includes("/certificate_packs")) {
      return { status: 200, headers: {}, body: JSON.stringify({ result: [{ status: "active" }] }) };
    }
    return { status: 404, headers: {}, body: "{}" };
  }
}

class StoreChecker implements ConnectionChecker {
  constructor(private readonly store: InMemoryConnectionStore) {}
  async check(organizationId: string, providerId: string) {
    const conns = (await this.store.listByProvider(organizationId, providerId)).filter((c) => c.status === ConnectionStatus.CONNECTED);
    const scopes = new Set<string>();
    for (const conn of conns) for (const scope of conn.scopes) scopes.add(scope);
    return { connected: conns.length > 0, scopes: [...scopes] };
  }
}
class CollectingAuditor implements Auditor {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

function principal(org: string, role: Principal["role"] = "MANAGER"): Principal {
  return { userId: randomUUID(), organizationId: org, role };
}
function ctx(p: Principal) {
  return { principal: p, requestId: randomUUID(), executionId: randomUUID() };
}

function build() {
  const router = new Router();
  const client = new CloudflareApiClient({ transport: router });
  const vault = new CredentialVault(new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }), new InMemoryVaultStore());
  const store = new InMemoryConnectionStore();
  const manager = new ConnectionManager({
    connections: store,
    pending: new InMemoryPendingAuthorizationStore(),
    vault,
    defaultRedirectUri: "https://x/cb",
  });
  manager.registerProvider(new CloudflareTokenProvider(client));
  const service = new CloudflareService({ connections: manager, client });
  const registry = new ToolRegistry();
  for (const def of createCloudflareTools(service)) registry.registerTool(def);
  const providers = new ProviderRegistry();
  providers.register(cloudflareProvider);
  const auditor = new CollectingAuditor();
  const executor = new ToolExecutor({
    registry,
    providers,
    authz: new AuthorizationService(),
    connections: new StoreChecker(store),
    auditor,
  });
  const connect = async (
    org: string,
    opts: { scopes?: string[]; zones?: CloudflareAccountContext["zones"]; accounts?: CloudflareAccountContext["accounts"] } = {},
  ): Promise<Connection> => {
    const id = randomUUID();
    const accounts = opts.accounts ?? [{ id: ACCOUNT, name: "Acme" }];
    const zones = opts.zones ?? [{ id: ZONE_A, name: "example.com", status: "active", accountId: ACCOUNT }];
    const scopes = opts.scopes ?? Object.values(CF_SCOPES);
    const credentialId = await vault.store_({
      organizationId: org,
      ref: `connection:${id}`,
      secret: JSON.stringify({ accessToken: TOKEN, tokenType: "bearer", expiresAt: 0, scopes, accounts, zones }),
    });
    const now = new Date().toISOString();
    const account: CloudflareAccountContext = {
      accountId: accounts.length === 1 ? accounts[0]!.id : "multiple",
      accounts,
      zones,
    };
    const conn: Connection = {
      id,
      organizationId: org,
      userId: randomUUID(),
      providerId: CLOUDFLARE_PROVIDER_ID,
      status: ConnectionStatus.CONNECTED,
      account,
      scopes,
      credentialId,
      createdAt: now,
      updatedAt: now,
    };
    await store.create(conn);
    return conn;
  };
  return { router, executor, auditor, registry, connect, service };
}

describe("Cloudflare vertical (e2e through the universal executor)", () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  it("lists DNS for an authorized zone and never returns the token", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    const out = await h.executor.execute("cloudflare.dns.records.list", { zone: "example.com" }, ctx(p));
    const blob = JSON.stringify(h.auditor.entries) + JSON.stringify(out.output);
    expect(blob).not.toContain(TOKEN);
    expect(h.router.urls.some((url) => url.includes(ZONE_A))).toBe(true);
    expect(h.router.urls.some((url) => url.includes(ZONE_B))).toBe(false);
  });

  it("does not call Cloudflare for a zone outside the connection", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await expect(h.executor.execute("cloudflare.dns.records.list", { zone: ZONE_B }, ctx(p))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.router.urls).toHaveLength(0);
  });

  it("requires input for ambiguous zones and multiple accounts", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A, {
      zones: [
        { id: ZONE_A, name: "example.com", accountId: ACCOUNT },
        { id: ZONE_B, name: "example.com", accountId: ACCOUNT },
      ],
      accounts: [
        { id: ACCOUNT, name: "Acme" },
        { id: "d".repeat(32), name: "Other" },
      ],
    });
    await expect(h.executor.execute("cloudflare.zone.get", { zone: "example.com" }, ctx(p))).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
    await expect(h.executor.execute("cloudflare.workers.list", {}, ctx(p))).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
    expect(h.router.urls).toHaveLength(0);
  });

  it("requires scope, blocks cross-tenant ids, and maps a dead token", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A, { scopes: [CF_SCOPES.ZONES_READ] });
    await expect(h.executor.execute("cloudflare.dns.records.list", { zone: "example.com" }, ctx(p))).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
    expect(h.router.urls).toHaveLength(0);
    const other = principal(ORG_B);
    const conn = await h.connect(ORG_A);
    await h.connect(ORG_B);
    await expect(h.executor.execute("cloudflare.accounts.list", { connectionId: conn.id }, ctx(other))).rejects.toMatchObject({ code: "NOT_FOUND" });
    const live = build();
    await live.connect(ORG_A);
    live.router.verifyStatus = 401;
    await expect(live.executor.execute("cloudflare.connection.test", {}, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "CONNECTION_REVOKED" });
  });

  it("reads worker and bucket metadata without object or script bodies", async () => {
    const p = principal(ORG_A);
    await h.connect(ORG_A);
    await h.executor.execute("cloudflare.worker.get", { worker: "api" }, ctx(p));
    await h.executor.execute("cloudflare.r2.bucket.get", { bucket: "assets" }, ctx(p));
    const health = (await h.executor.execute("cloudflare.health.summary", {}, ctx(p))).output as { consistency: string };
    expect(health.consistency).toBe("OBSERVED");
    expect(h.router.urls.some((url) => url.includes("/objects") || url.includes("/workers/scripts/api"))).toBe(false);
    const ids = h.registry.list().map((tool) => tool.id);
    for (const forbidden of FORBIDDEN_CLOUD_TOOL_IDS) expect(ids).not.toContain(forbidden);
    expect(() => new AuthorizationService().requireAll(principal(ORG_A, "VIEWER"), ["cloudflare.connect"])).toThrow(/permission/u);
  });
});
