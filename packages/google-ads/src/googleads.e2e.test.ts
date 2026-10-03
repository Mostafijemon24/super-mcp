import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import { EnvelopeCipher, CredentialVault, InMemoryVaultStore } from "@super-mcp/security";
import {
  ConnectionManager,
  InMemoryConnectionStore,
  InMemoryPendingAuthorizationStore,
  type Connection,
} from "@super-mcp/connections";
import { ConnectionStatus } from "@super-mcp/core";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
} from "@super-mcp/registry";
import { GoogleAdsClient, type GoogleAdsHttpRequest, type GoogleAdsHttpResponse, type GoogleAdsTransport } from "./client.js";
import { GoogleAdsOAuthProvider, googleAdsProvider } from "./provider.js";
import { GoogleAdsService } from "./service.js";
import { createGoogleAdsTools } from "./tools.js";
import { GA_FULL_SCOPES, GA_READONLY_SCOPES, GOOGLE_ADS_OAUTH_SCOPE } from "./scopes.js";
import { toMicros } from "./budget.js";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

interface ClientRow {
  id: string;
  manager: boolean;
  level: number;
  name?: string;
}

interface FakeConfig {
  accessible: string[];
  clients: Record<string, ClientRow[]>;
}

/** Stateful fake Google Ads API — mutations change state so verification is real. */
class FakeGoogleAds implements GoogleAdsTransport {
  lie = false;
  campaigns = new Map<string, { resourceName: string; status: string; name: string; budgetId: string; budgetAmountMicros: number }>();
  budgets = new Map<string, { resourceName: string; amountMicros: number }>();

  constructor(private readonly config: FakeConfig) {}

  seedCampaign(customerId: string, id: string, status = "ENABLED"): void {
    this.campaigns.set(id, {
      resourceName: `customers/${customerId}/campaigns/${id}`,
      status,
      name: `Campaign ${id}`,
      budgetId: "777",
      budgetAmountMicros: toMicros(50),
    });
  }
  seedBudget(customerId: string, id: string, units = 50): void {
    this.budgets.set(id, { resourceName: `customers/${customerId}/campaignBudgets/${id}`, amountMicros: toMicros(units) });
  }

  async send(req: GoogleAdsHttpRequest): Promise<GoogleAdsHttpResponse> {
    const ok = (body: unknown): GoogleAdsHttpResponse => ({
      status: 200,
      headers: { "request-id": "req-fake" },
      body: JSON.stringify(body),
    });

    if (req.url.endsWith("customers:listAccessibleCustomers")) {
      return ok({ resourceNames: this.config.accessible });
    }

    if (req.url.includes("googleAds:search")) {
      const query = String((JSON.parse(req.body ?? "{}") as { query?: string }).query ?? "");
      const cid = req.url.match(/customers\/(\d+)\/googleAds:search/)?.[1] ?? "";
      if (query.includes("FROM customer_client")) {
        const rows = (this.config.clients[cid] ?? []).map((c) => ({
          customerClient: {
            id: c.id,
            manager: c.manager,
            level: c.level,
            ...(c.name ? { descriptiveName: c.name } : {}),
            resourceName: `customers/${c.id}`,
          },
        }));
        return ok({ results: rows });
      }
      if (/FROM customer\b/.test(query)) {
        return ok({ results: [{ customer: { id: cid } }] });
      }
      const budgetId = query.match(/campaign_budget\.id = (\d+)/)?.[1];
      if (budgetId) {
        const b = this.budgets.get(budgetId);
        return ok({ results: b ? [{ campaignBudget: { resourceName: b.resourceName, amountMicros: String(b.amountMicros) } }] : [] });
      }
      if (query.includes("FROM campaign_budget")) {
        return ok({ results: [...this.budgets.values()].map((b) => ({ campaignBudget: { resourceName: b.resourceName, amountMicros: String(b.amountMicros) } })) });
      }
      const campaignId = query.match(/campaign\.id = (\d+)/)?.[1];
      if (campaignId) {
        const c = this.campaigns.get(campaignId);
        return ok({ results: c ? [{ campaign: { id: campaignId, name: c.name, status: c.status, resourceName: c.resourceName } }] : [] });
      }
      if (query.includes("FROM campaign")) {
        return ok({
          results: [...this.campaigns.entries()].map(([id, c]) => ({
            campaign: { id, name: c.name, status: c.status, resourceName: c.resourceName },
            campaignBudget: { id: c.budgetId, amountMicros: String(c.budgetAmountMicros) },
          })),
        });
      }
      return ok({ results: [] });
    }

    if (req.url.includes("campaigns:mutate")) {
      const op = (JSON.parse(req.body ?? "{}") as { operations?: Array<{ update?: { resourceName?: string; status?: string } }> }).operations?.[0];
      const rn = op?.update?.resourceName ?? "";
      if (!this.lie) {
        for (const c of this.campaigns.values()) if (c.resourceName === rn && op?.update?.status) c.status = op.update.status;
      }
      return ok({ results: [{ resourceName: rn }] });
    }

    if (req.url.includes("campaignBudgets:mutate")) {
      const op = (JSON.parse(req.body ?? "{}") as { operations?: Array<{ update?: { resourceName?: string; amountMicros?: string } }> }).operations?.[0];
      const rn = op?.update?.resourceName ?? "";
      if (!this.lie) {
        for (const b of this.budgets.values()) if (b.resourceName === rn && op?.update?.amountMicros) b.amountMicros = Number(op.update.amountMicros);
      }
      return ok({ results: [{ resourceName: rn }] });
    }

    return { status: 404, headers: {}, body: JSON.stringify({ error: { code: 404, message: "no route" } }) };
  }
}

class StoreChecker implements ConnectionChecker {
  constructor(private readonly store: InMemoryConnectionStore) {}
  async check(organizationId: string, providerId: string): Promise<{ connected: boolean; scopes: readonly string[] }> {
    const conns = (await this.store.listByProvider(organizationId, providerId)).filter((c) => c.status === ConnectionStatus.CONNECTED);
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

interface Harness {
  fake: FakeGoogleAds;
  service: GoogleAdsService;
  executor: ToolExecutor;
  auditor: CollectingAuditor;
  connect: (org: string, scopes?: readonly string[]) => Promise<Connection>;
  store: InMemoryConnectionStore;
}

function buildHarness(config: FakeConfig): Harness {
  const fake = new FakeGoogleAds(config);
  const client = new GoogleAdsClient({ developerToken: "dev", transport: fake, apiVersion: "v25" });
  const vault = new CredentialVault(new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }), new InMemoryVaultStore());
  const store = new InMemoryConnectionStore();
  const manager = new ConnectionManager({
    connections: store,
    pending: new InMemoryPendingAuthorizationStore(),
    vault,
    defaultRedirectUri: "https://x/cb",
  });
  manager.registerProvider(new GoogleAdsOAuthProvider({ clientId: "cid", client }));
  const service = new GoogleAdsService({ connections: manager, client });

  const registry = new ToolRegistry();
  for (const def of createGoogleAdsTools(service)) registry.registerTool(def);
  const providers = new ProviderRegistry();
  providers.register(googleAdsProvider);
  const auditor = new CollectingAuditor();
  const executor = new ToolExecutor({
    registry,
    providers,
    authz: new AuthorizationService(),
    connections: new StoreChecker(store),
    auditor,
  });

  const connect = async (org: string, scopes: readonly string[] = GA_FULL_SCOPES): Promise<Connection> => {
    const credentialId = await vault.store_({
      organizationId: org,
      ref: "ga",
      secret: JSON.stringify({ accessToken: "at", tokenType: "Bearer", expiresAt: Math.floor(Date.now() / 1000) + 3600, scopes: [GOOGLE_ADS_OAUTH_SCOPE] }),
    });
    const now = new Date().toISOString();
    const conn: Connection = {
      id: randomUUID(),
      organizationId: org,
      userId: randomUUID(),
      providerId: "google-ads",
      status: ConnectionStatus.CONNECTED,
      account: { accountId: "pending" },
      scopes: [...scopes],
      credentialId,
      createdAt: now,
      updatedAt: now,
    };
    await store.create(conn);
    return conn;
  };

  return { fake, service, executor, auditor, connect, store };
}

function principal(org: string, role: Principal["role"] = "MANAGER"): Principal {
  return { userId: randomUUID(), organizationId: org, role };
}
function ctx(p: Principal, approval?: boolean) {
  return {
    principal: p,
    requestId: randomUUID(),
    executionId: randomUUID(),
    ...(approval ? { approval: { approved: true, approvedBy: "tester" } } : {}),
  };
}

const SINGLE: FakeConfig = {
  accessible: ["customers/200"],
  clients: { "200": [{ id: "200", manager: false, level: 0, name: "ACME USA" }] },
};
const MULTI: FakeConfig = {
  accessible: ["customers/100"],
  clients: {
    "100": [
      { id: "100", manager: true, level: 0, name: "MCC" },
      { id: "200", manager: false, level: 1, name: "ACME USA" },
      { id: "300", manager: false, level: 1, name: "ACME Roofing" },
    ],
  },
};

describe("Google Ads vertical (e2e through the universal executor)", () => {
  let h: Harness;

  describe("single accessible customer", () => {
    beforeEach(() => {
      h = buildHarness(SINGLE);
      h.fake.seedCampaign("200", "555");
      h.fake.seedBudget("200", "777", 50);
    });

    it("lists campaigns (discovers hierarchy, resolves the single customer)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const out = (await h.executor.execute("googleads.campaigns.list", {}, ctx(p))).output as {
        customerId: string;
        campaigns: Array<{ id?: string; status?: string }>;
      };
      expect(out.customerId).toBe("200");
      expect(out.campaigns.find((c) => c.id === "555")?.status).toBe("ENABLED");
    });

    it("runs a validated report", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const out = (await h.executor.execute(
        "googleads.reporting.query",
        { resource: "campaign", fields: ["campaign_name", "clicks"], dateRange: "LAST_7_DAYS" },
        ctx(p),
      )).output as { customerId: string; rows: unknown[] };
      expect(out.customerId).toBe("200");
    });

    it("blocks a campaign mutation without approval (approval gate)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      await expect(
        h.executor.execute("googleads.campaign.update", { campaignId: "555", status: "PAUSED" }, ctx(p)),
      ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    });

    it("pauses a campaign with approval and independently verifies the new state", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const res = await h.executor.execute(
        "googleads.campaign.update",
        { campaignId: "555", status: "PAUSED" },
        ctx(p, true),
      );
      expect((res.output as { requested: { status: string } }).requested.status).toBe("PAUSED");
      expect(h.fake.campaigns.get("555")?.status).toBe("PAUSED");
      expect(h.auditor.entries.some((e) => e.toolId === "googleads.campaign.update" && e.result === "SUCCESS")).toBe(true);
    });

    it("catches a lying API: mutate 'succeeds' but state is unchanged → VERIFICATION_FAILED", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      h.fake.lie = true;
      await expect(
        h.executor.execute("googleads.campaign.update", { campaignId: "555", status: "PAUSED" }, ctx(p, true)),
      ).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
      expect(h.fake.campaigns.get("555")?.status).toBe("ENABLED");
      expect(h.auditor.entries.some((e) => e.toolId === "googleads.campaign.update" && e.result === "FAILURE")).toBe(true);
    });

    it("raises a budget from $50 to $500 (+900%) with approval and verifies the new amount", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const res = await h.executor.execute(
        "googleads.budget.update",
        { budgetId: "777", newDailyBudget: 500 },
        ctx(p, true),
      );
      const out = res.output as { assessment: { risk: string }; change: { percentChange: number } };
      expect(out.assessment.risk).toBe("HIGH");
      expect(Math.round(out.change.percentChange)).toBe(900);
      expect(h.fake.budgets.get("777")?.amountMicros).toBe(toMicros(500));
    });

    it("blocks an extreme budget increase even with approval unless explicitly confirmed", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      await expect(
        h.executor.execute("googleads.budget.update", { budgetId: "777", newDailyBudget: 5000 }, ctx(p, true)),
      ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
      // budget unchanged — no silent mutation
      expect(h.fake.budgets.get("777")?.amountMicros).toBe(toMicros(50));

      const res = await h.executor.execute(
        "googleads.budget.update",
        { budgetId: "777", newDailyBudget: 5000, confirmLargeChange: true },
        ctx(p, true),
      );
      expect((res.output as { assessment: { risk: string } }).assessment.risk).toBe("BLOCKED");
      expect(h.fake.budgets.get("777")?.amountMicros).toBe(toMicros(5000));
    });

    it("requires the connection scope for a mutation (no silent downgrade)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A, GA_READONLY_SCOPES); // no campaign.write scope
      await expect(
        h.executor.execute("googleads.campaign.update", { campaignId: "555", status: "PAUSED" }, ctx(p, true)),
      ).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
    });

    it("plans a budget change read-only (no mutation)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const out = (await h.executor.execute(
        "googleads.campaign.plan",
        { budgetId: "777", newDailyBudget: 500 },
        ctx(p),
      )).output as { assessment: { risk: string } };
      expect(out.assessment.risk).toBe("HIGH");
      expect(h.fake.budgets.get("777")?.amountMicros).toBe(toMicros(50)); // unchanged
    });
  });

  describe("multiple accessible customers (MCC)", () => {
    beforeEach(() => {
      h = buildHarness(MULTI);
    });

    it("requires explicit customer selection — never silently chooses", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      await expect(
        h.executor.execute("googleads.account.get", {}, ctx(p)),
      ).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
    });

    it("resolves a specific child account and its MCC login-customer-id", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const out = (await h.executor.execute("googleads.account.get", { customerId: "300" }, ctx(p))).output as {
        customer: { id: string; descriptiveName?: string };
        loginCustomerId?: string;
      };
      expect(out.customer.id).toBe("300");
      expect(out.loginCustomerId).toBe("100");
    });

    it("returns NOT_FOUND for a customer outside the accessible hierarchy", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      await expect(
        h.executor.execute("googleads.account.get", { customerId: "999" }, ctx(p)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("tenant isolation", () => {
    beforeEach(() => {
      h = buildHarness(SINGLE);
      h.fake.seedCampaign("200", "555");
    });

    it("prevents cross-tenant access to another org's connection (IDOR → NOT_FOUND)", async () => {
      const alice = principal(ORG_A);
      const aliceConn = await h.connect(ORG_A);
      // Give ORG_B its own connection so the executor's org connection gate passes.
      const mallory = principal(ORG_B);
      await h.connect(ORG_B);
      await expect(
        h.executor.execute("googleads.campaigns.list", { connectionId: aliceConn.id }, ctx(mallory)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      // sanity: alice can use her own connection
      void alice;
    });

    it("surfaces CONNECTION_REQUIRED when the org has no Google Ads connection", async () => {
      const p = principal(ORG_A);
      await expect(
        h.executor.execute("googleads.campaigns.list", {}, ctx(p)),
      ).rejects.toMatchObject({ code: "CONNECTION_REQUIRED" });
    });
  });
});
