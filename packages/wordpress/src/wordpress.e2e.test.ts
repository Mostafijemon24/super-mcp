import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import { EnvelopeCipher, CredentialVault, InMemoryVaultStore } from "@super-mcp/security";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
} from "@super-mcp/registry";
import type {
  ConnectionFullRow,
  ConsumedPairing,
  ConnectorAuthRow,
  PairingSessionRow,
  WebsiteRow,
} from "@super-mcp/database";
import { ReferenceConnector } from "@super-mcp/wordpress-reference";
import { WordPressConnectorClient } from "./connector-client.js";
import { WordPressService, type ConnectorAdminRepo, type PairingRepo, type WebsiteReader, type WpConnectionRepo } from "./service.js";
import { createWordPressTools } from "./tools.js";
import { wordpressProvider } from "./provider.js";

// ── In-memory, genuinely-stateful fakes (mirroring RLS org scoping) ───────────

class FakeWebsites implements WebsiteReader {
  readonly rows = new Map<string, WebsiteRow>();
  async get(ctx: { organizationId: string }, id: string): Promise<WebsiteRow | undefined> {
    const row = this.rows.get(id);
    if (!row || row.organization_id !== ctx.organizationId) return undefined;
    return row;
  }
  seed(organizationId: string, url: string): WebsiteRow {
    const row: WebsiteRow = {
      id: randomUUID(),
      organization_id: organizationId,
      url,
      name: null,
      status: "ACTIVE",
      created_at: new Date().toISOString(),
    };
    this.rows.set(row.id, row);
    return row;
  }
}

class ConnStore {
  readonly rows = new Map<string, ConnectionFullRow>();
}

class FakeWpConnections implements WpConnectionRepo {
  constructor(private readonly store: ConnStore) {}
  async createPairing(
    ctx: { userId: string; organizationId: string },
    input: { websiteId: string; siteUrl: string },
  ): Promise<ConnectionFullRow> {
    const row: ConnectionFullRow = {
      id: randomUUID(),
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      provider_id: "wordpress",
      status: "PAIRING",
      account: { websiteId: input.websiteId, siteUrl: input.siteUrl },
      scopes: [],
      credential_id: null,
      connector_version: null,
      last_heartbeat: null,
      failed_auth_count: 0,
      paired_at: null,
      last_verified_at: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.store.rows.set(row.id, row);
    return row;
  }
  async getFull(ctx: { organizationId: string }, id: string): Promise<ConnectionFullRow | undefined> {
    const row = this.store.rows.get(id);
    if (!row || row.organization_id !== ctx.organizationId) return undefined;
    return row;
  }
  async findByWebsite(ctx: { organizationId: string }, websiteId: string): Promise<ConnectionFullRow[]> {
    return [...this.store.rows.values()].filter(
      (r) => r.organization_id === ctx.organizationId && r.account?.websiteId === websiteId,
    );
  }
  async markVerified(
    ctx: { organizationId: string },
    id: string,
    input: { ok: boolean; error?: string },
  ): Promise<void> {
    const row = this.store.rows.get(id);
    if (row && row.organization_id === ctx.organizationId) {
      row.last_verified_at = new Date().toISOString();
      row.last_error = input.ok ? null : (input.error ?? "failed");
    }
  }
}

class FakePairing implements PairingRepo {
  readonly sessions = new Map<string, PairingSessionRow & { token_hash: string }>();
  async create(
    ctx: { userId: string; organizationId: string },
    input: { websiteId: string; connectionId: string; siteUrl: string; tokenHash: string; expiresAt: Date },
  ): Promise<PairingSessionRow> {
    const row: PairingSessionRow & { token_hash: string } = {
      id: randomUUID(),
      organization_id: ctx.organizationId,
      website_id: input.websiteId,
      connection_id: input.connectionId,
      site_url: input.siteUrl,
      status: "PENDING",
      expires_at: input.expiresAt.toISOString(),
      consumed_at: null,
      created_at: new Date().toISOString(),
      token_hash: input.tokenHash,
    };
    this.sessions.set(input.tokenHash, row);
    return row;
  }
}

class FakeConnectorAdmin implements ConnectorAdminRepo {
  constructor(
    private readonly store: ConnStore,
    private readonly pairing: FakePairing,
  ) {}
  async consumePairing(tokenHash: string, now: Date = new Date()): Promise<ConsumedPairing> {
    const s = this.pairing.sessions.get(tokenHash);
    if (!s || s.status !== "PENDING" || new Date(s.expires_at) <= now) {
      throw new Error("UNAUTHORIZED: invalid/expired/used pairing token");
    }
    s.status = "CONSUMED";
    s.consumed_at = new Date().toISOString();
    return {
      id: s.id,
      organizationId: s.organization_id,
      connectionId: s.connection_id,
      websiteId: s.website_id,
      siteUrl: s.site_url,
    };
  }
  async activateConnection(input: {
    connectionId: string;
    organizationId: string;
    credentialId: string;
    scopes: readonly string[];
    account: Record<string, unknown>;
    connectorVersion: string;
  }): Promise<void> {
    const row = this.store.rows.get(input.connectionId);
    if (!row || row.organization_id !== input.organizationId) throw new Error("not found");
    row.status = "CONNECTED";
    row.credential_id = input.credentialId;
    row.scopes = [...input.scopes];
    row.account = { ...(row.account ?? {}), ...input.account };
    row.connector_version = input.connectorVersion;
    row.paired_at = new Date().toISOString();
    row.last_verified_at = new Date().toISOString();
    row.last_error = null;
  }
  async getConnectorAuth(connectionId: string): Promise<ConnectorAuthRow | undefined> {
    const row = this.store.rows.get(connectionId);
    if (!row) return undefined;
    return {
      id: row.id,
      organizationId: row.organization_id,
      status: row.status,
      credentialId: row.credential_id,
    };
  }
  async recordHeartbeat(input: { connectionId: string; organizationId: string; connectorVersion?: string }): Promise<void> {
    const row = this.store.rows.get(input.connectionId);
    if (row && row.organization_id === input.organizationId) {
      row.last_heartbeat = new Date().toISOString();
      if (input.connectorVersion) row.connector_version = input.connectorVersion;
      row.failed_auth_count = 0;
    }
  }
}

class StoreConnectionChecker implements ConnectionChecker {
  constructor(private readonly store: ConnStore) {}
  async check(organizationId: string, providerId: string): Promise<{ connected: boolean; scopes: readonly string[] }> {
    const conns = [...this.store.rows.values()].filter(
      (r) => r.organization_id === organizationId && r.provider_id === providerId && r.status === "CONNECTED",
    );
    const scopes = new Set<string>();
    for (const c of conns) for (const s of c.scopes) scopes.add(s);
    return { connected: conns.length > 0, scopes: [...scopes] };
  }
}

class CollectingAuditor implements Auditor {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

// ── Harness ───────────────────────────────────────────────────────────────────

const SITE_URL = "https://ref.example.com";
const ORG_A = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";

interface Harness {
  service: WordPressService;
  executor: ToolExecutor;
  websites: FakeWebsites;
  connStore: ConnStore;
  auditor: CollectingAuditor;
  setConnector: (c: ReferenceConnector) => void;
  principal: (org: string, role?: Principal["role"]) => Principal;
  makeService: (opts: { tokenTtlMs?: number }) => WordPressService;
}

function buildHarness(): Harness {
  const connStore = new ConnStore();
  const websites = new FakeWebsites();
  const pairing = new FakePairing();
  const connectorAdmin = new FakeConnectorAdmin(connStore, pairing);
  const wpConnections = new FakeWpConnections(connStore);
  const vault = new CredentialVault(
    new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }),
    new InMemoryVaultStore(),
  );

  let connector: ReferenceConnector | undefined;
  const client = new WordPressConnectorClient({
    transport: { send: (req) => {
      if (!connector) throw new Error("connector not paired yet");
      return connector.send(req);
    } },
    ssrf: { allowHosts: ["ref.example.com"] },
  });

  const baseDeps = { websites, wpConnections, pairing, connectorAdmin, vault, client };
  const service = new WordPressService(baseDeps);
  const makeService = (opts: { tokenTtlMs?: number }) => new WordPressService({ ...baseDeps, ...opts });

  const registry = new ToolRegistry();
  for (const def of createWordPressTools(service)) registry.registerTool(def);
  const providers = new ProviderRegistry();
  providers.register(wordpressProvider);
  const auditor = new CollectingAuditor();
  const executor = new ToolExecutor({
    registry,
    providers,
    authz: new AuthorizationService(),
    connections: new StoreConnectionChecker(connStore),
    auditor,
  });

  return {
    service,
    executor,
    websites,
    connStore,
    auditor,
    setConnector: (c) => {
      connector = c;
    },
    principal: (org, role = "MANAGER") => ({ userId: randomUUID(), organizationId: org, role }),
    makeService,
  };
}

async function pairSite(
  h: Harness,
  principal: Principal,
  websiteId: string,
  repairsEffective = true,
  capabilities?: readonly string[],
): Promise<string> {
  const begin = await h.service.beginPairing(principal, { websiteId });
  const done = await h.service.completePairing({
    token: begin.token,
    site: { connectorVersion: "1.0.0", ...(capabilities ? { capabilities } : {}) },
  });
  h.setConnector(
    new ReferenceConnector({
      secret: done.secret,
      connectionId: done.connectionId,
      siteUrl: SITE_URL,
      repairsEffective,
      ...(capabilities ? { capabilities } : {}),
    }),
  );
  return done.connectionId;
}

function ctx(principal: Principal, approval?: boolean) {
  return {
    principal,
    requestId: randomUUID(),
    executionId: randomUUID(),
    ...(approval ? { approval: { approved: true, approvedBy: "tester" } } : {}),
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("WordPress vertical slice (e2e)", () => {
  let h: Harness;
  beforeEach(() => {
    h = buildHarness();
  });

  it("pairs, tests, diagnoses, plans, applies an approved repair, and independently verifies", async () => {
    const principal = h.principal(ORG_A);
    const site = h.websites.seed(ORG_A, SITE_URL);
    const connectionId = await pairSite(h, principal, site.id);

    // connection.test
    const test = (await h.executor.execute("wordpress.connection.test", { connectionId }, ctx(principal))).output as {
      connected: boolean;
    };
    expect(test.connected).toBe(true);

    // diagnose — real findings from the degraded reference site
    const diag = (await h.executor.execute("wordpress.diagnose", { connectionId }, ctx(principal))).output as {
      findings: Array<{ id: string; checkId: string; recommendedAction?: string }>;
    };
    const permalink = diag.findings.find((f) => f.checkId === "permalinks");
    expect(permalink?.recommendedAction).toBe("flush_rewrite_rules");

    // plan
    const plan = (await h.executor.execute("wordpress.repair.plan", { connectionId }, ctx(principal))).output as {
      plan: { steps: Array<{ action: string; checkId: string; requiresApproval: boolean }> };
    };
    const step = plan.plan.steps.find((s) => s.action === "flush_rewrite_rules");
    expect(step?.requiresApproval).toBe(true);

    // repair.apply WITH approval → executes + independent verify passes
    const applied = await h.executor.execute(
      "wordpress.repair.apply",
      { connectionId, action: "flush_rewrite_rules", checkId: "permalinks" },
      ctx(principal, true),
    );
    expect((applied.output as { applied: boolean }).applied).toBe(true);

    // independent verify tool confirms live state is now healthy for that check
    const verify = (await h.executor.execute(
      "wordpress.repair.verify",
      { connectionId, checkId: "permalinks" },
      ctx(principal),
    )).output as { verified: boolean };
    expect(verify.verified).toBe(true);

    expect(h.auditor.entries.some((e) => e.toolId === "wordpress.repair.apply" && e.result === "SUCCESS")).toBe(true);
  });

  it("blocks repair.apply without approval (mutation approval gate)", async () => {
    const principal = h.principal(ORG_A);
    const site = h.websites.seed(ORG_A, SITE_URL);
    const connectionId = await pairSite(h, principal, site.id);

    await expect(
      h.executor.execute(
        "wordpress.repair.apply",
        { connectionId, action: "flush_rewrite_rules", checkId: "permalinks" },
        ctx(principal), // no approval
      ),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
  });

  it("independent verification catches a lying connector (HTTP success is not proof)", async () => {
    const principal = h.principal(ORG_A);
    const site = h.websites.seed(ORG_A, SITE_URL);
    // Connector reports success but does NOT change state.
    const connectionId = await pairSite(h, principal, site.id, false);

    await expect(
      h.executor.execute(
        "wordpress.repair.apply",
        { connectionId, action: "flush_rewrite_rules", checkId: "permalinks" },
        ctx(principal, true),
      ),
    ).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });

    expect(h.auditor.entries.some((e) => e.toolId === "wordpress.repair.apply" && e.result === "FAILURE")).toBe(true);
  });

  it("prevents cross-tenant access to another org's connection (IDOR)", async () => {
    const alice = h.principal(ORG_A);
    const aliceSite = h.websites.seed(ORG_A, SITE_URL);
    const aliceConnId = await pairSite(h, alice, aliceSite.id);

    // Give ORG_B its own connected WP connection so the executor's org-level
    // connection gate passes — isolating the test to the handler's IDOR guard.
    const mallory = h.principal(ORG_B);
    const mallorySite = h.websites.seed(ORG_B, "https://ref.example.com");
    await pairSite(h, mallory, mallorySite.id);

    // Mallory presents Alice's connection id; the tenant-scoped lookup finds nothing.
    await expect(
      h.executor.execute("wordpress.site.get", { connectionId: aliceConnId }, ctx(mallory)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects reuse of a one-time pairing token (single-use)", async () => {
    const principal = h.principal(ORG_A);
    const site = h.websites.seed(ORG_A, SITE_URL);
    const begin = await h.service.beginPairing(principal, { websiteId: site.id });
    await h.service.completePairing({ token: begin.token, site: { connectorVersion: "1.0.0" } });
    await expect(
      h.service.completePairing({ token: begin.token, site: { connectorVersion: "1.0.0" } }),
    ).rejects.toBeTruthy();
  });

  it("rejects an expired pairing token", async () => {
    const principal = h.principal(ORG_A);
    const site = h.websites.seed(ORG_A, SITE_URL);
    // A service whose pairing tokens are already expired on creation.
    const expiredSvc = h.makeService({ tokenTtlMs: -1000 });
    const begin = await expiredSvc.beginPairing(principal, { websiteId: site.id });
    await expect(
      expiredSvc.completePairing({ token: begin.token, site: { connectorVersion: "1.0.0" } }),
    ).rejects.toBeTruthy();
  });

  it("requires explicit selection — no silent website guessing", async () => {
    const principal = h.principal(ORG_A);
    await expect(h.service.resolveConnection(principal, {})).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
  });

  it("refuses a repair the connector did not advertise (capability negotiation)", async () => {
    const principal = h.principal(ORG_A);
    const site = h.websites.seed(ORG_A, SITE_URL);
    // Paired read-only: no repair.apply capability.
    const connectionId = await pairSite(h, principal, site.id, true, ["site.info", "health.check"]);

    await expect(
      h.executor.execute(
        "wordpress.repair.apply",
        { connectionId, action: "flush_rewrite_rules", checkId: "permalinks" },
        ctx(principal, true),
      ),
    ).rejects.toMatchObject({ code: "CAPABILITY_NOT_SUPPORTED" });
  });

  it("surfaces CONNECTION_REQUIRED when pairing is incomplete", async () => {
    const principal = h.principal(ORG_A);
    const site = h.websites.seed(ORG_A, SITE_URL);
    // begin pairing but do NOT complete → connection stays PAIRING
    await h.service.beginPairing(principal, { websiteId: site.id });
    await expect(
      h.service.resolveConnection(principal, { websiteId: site.id }),
    ).rejects.toMatchObject({ code: "CONNECTION_REQUIRED" });
  });
});
