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
import {
  MetaMarketingClient,
  type MetaHttpRequest,
  type MetaHttpResponse,
  type MetaTransport,
} from "./client.js";
import { metaAdsProvider, MetaOAuthProvider } from "./provider.js";
import { MetaAdsService, type MetaAccount } from "./service.js";
import { createMetaAdsTools } from "./tools.js";
import { META_FULL_SCOPES, META_READONLY_SCOPES, META_ADS_PROVIDER_ID } from "./scopes.js";
import { META_FULL_OAUTH_SCOPES } from "./api-version.js";
import type { MetaAdAccount } from "./types.js";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

interface SeedCampaign {
  id: string;
  accountId: string;
  name: string;
  status: string;
  dailyBudget?: number; // minor units
}

/** Stateful fake Graph API — mutations change state so verification is real. */
class FakeMeta implements MetaTransport {
  lie = false;
  mutations = 0;
  accounts = new Map<string, { account_id: string; currency: string; name: string }>();
  campaigns = new Map<string, SeedCampaign>();

  seedAccount(id: string, currency = "USD"): void {
    this.accounts.set(id, { account_id: id, currency, name: `Account ${id}` });
  }
  seedCampaign(c: SeedCampaign): void {
    this.campaigns.set(c.id, c);
  }

  async send(req: MetaHttpRequest): Promise<MetaHttpResponse> {
    const ok = (body: unknown): MetaHttpResponse => ({
      status: 200,
      headers: { "x-fb-trace-id": "trace-e2e" },
      body: JSON.stringify(body),
    });
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/v\d+\.\d+\//u, ""); // strip "/v26.0/"

    if (req.method === "GET") {
      if (path === "me") return ok({ id: "user-1", name: "Tester" });
      if (path === "me/businesses") return ok({ data: [{ id: "900", name: "Biz" }] });
      if (path === "me/adaccounts") {
        return ok({
          data: [...this.accounts.values()].map((a) => ({
            account_id: a.account_id,
            id: `act_${a.account_id}`,
            name: a.name,
            currency: a.currency,
            account_status: 1,
          })),
        });
      }
      const insightsMatch = path.match(/^(act_\d+|\d+)\/insights$/u);
      if (insightsMatch) return ok({ data: [{ spend: "123.45", impressions: "1000" }] });

      const campaignsMatch = path.match(/^act_(\d+)\/campaigns$/u);
      if (campaignsMatch) {
        const acct = campaignsMatch[1]!;
        const data = [...this.campaigns.values()]
          .filter((c) => c.accountId === acct)
          .map((c) => this.campaignNode(c));
        return ok({ data });
      }
      if (/^act_\d+\/(adsets|ads)$/u.test(path)) return ok({ data: [] });

      const acctMatch = path.match(/^act_(\d+)$/u);
      if (acctMatch) {
        const a = this.accounts.get(acctMatch[1]!);
        return a
          ? ok({ account_id: a.account_id, id: `act_${a.account_id}`, name: a.name, currency: a.currency, account_status: 1 })
          : { status: 404, headers: {}, body: JSON.stringify({ error: { code: 803, message: "no account" } }) };
      }

      const nodeMatch = path.match(/^(\d+)$/u);
      if (nodeMatch) {
        const c = this.campaigns.get(nodeMatch[1]!);
        return c
          ? ok(this.campaignNode(c))
          : { status: 404, headers: {}, body: JSON.stringify({ error: { code: 803, message: "no node" } }) };
      }
    }

    if (req.method === "POST") {
      const nodeMatch = path.match(/^(\d+)$/u);
      if (nodeMatch) {
        this.mutations += 1;
        const c = this.campaigns.get(nodeMatch[1]!);
        const params = new URLSearchParams(req.body ?? "");
        if (c && !this.lie) {
          if (params.has("status")) c.status = params.get("status")!;
          if (params.has("daily_budget")) c.dailyBudget = Number(params.get("daily_budget"));
        }
        return ok({ id: nodeMatch[1], success: true });
      }
    }

    return { status: 404, headers: {}, body: JSON.stringify({ error: { code: 803, message: "no route" } }) };
  }

  private campaignNode(c: SeedCampaign): Record<string, unknown> {
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      account_id: c.accountId,
      ...(c.dailyBudget !== undefined ? { daily_budget: String(c.dailyBudget) } : {}),
    };
  }
}

class StoreChecker implements ConnectionChecker {
  constructor(private readonly store: InMemoryConnectionStore) {}
  async check(organizationId: string, providerId: string): Promise<{ connected: boolean; scopes: readonly string[] }> {
    const conns = (await this.store.listByProvider(organizationId, providerId)).filter(
      (c) => c.status === ConnectionStatus.CONNECTED,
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

interface Harness {
  fake: FakeMeta;
  service: MetaAdsService;
  executor: ToolExecutor;
  auditor: CollectingAuditor;
  store: InMemoryConnectionStore;
  connect: (org: string, opts?: { scopes?: readonly string[]; accountIds?: string[] }) => Promise<Connection>;
}

function adAccount(id: string, connectionId: string, currency = "USD"): MetaAdAccount {
  return { id, actId: `act_${id}`, name: `Account ${id}`, currency, connectionId };
}

function buildHarness(): Harness {
  const fake = new FakeMeta();
  const client = new MetaMarketingClient({ transport: fake, apiVersion: "v26.0" });
  const vault = new CredentialVault(
    new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }),
    new InMemoryVaultStore(),
  );
  const store = new InMemoryConnectionStore();
  const manager = new ConnectionManager({
    connections: store,
    pending: new InMemoryPendingAuthorizationStore(),
    vault,
    defaultRedirectUri: "https://x/cb",
  });
  manager.registerProvider(new MetaOAuthProvider({ clientId: "app", clientSecret: "secret", client }));
  const service = new MetaAdsService({ connections: manager, client });

  const registry = new ToolRegistry();
  for (const def of createMetaAdsTools(service)) registry.registerTool(def);
  const providers = new ProviderRegistry();
  providers.register(metaAdsProvider);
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
    opts: { scopes?: readonly string[]; accountIds?: string[] } = {},
  ): Promise<Connection> => {
    const credentialId = await vault.store_({
      organizationId: org,
      ref: "meta",
      secret: JSON.stringify({
        accessToken: "LONG",
        tokenType: "Bearer",
        expiresAt: Math.floor(Date.now() / 1000) + 5_184_000,
        scopes: META_FULL_OAUTH_SCOPES,
      }),
    });
    const now = new Date().toISOString();
    const id = randomUUID();
    const accountIds = opts.accountIds ?? ["111"];
    const account: MetaAccount = {
      accountId: "meta",
      adAccounts: accountIds.map((aid) => adAccount(aid, id, fake.accounts.get(aid)?.currency ?? "USD")),
      discoveredAt: now,
    };
    const conn: Connection = {
      id,
      organizationId: org,
      userId: randomUUID(),
      providerId: META_ADS_PROVIDER_ID,
      status: ConnectionStatus.CONNECTED,
      account: account as unknown as Connection["account"],
      scopes: [...(opts.scopes ?? META_FULL_SCOPES)],
      credentialId,
      createdAt: now,
      updatedAt: now,
    };
    await store.create(conn);
    return conn;
  };

  return { fake, service, executor, auditor, store, connect };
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

describe("Meta Ads vertical (e2e through the universal executor)", () => {
  let h: Harness;

  describe("single accessible ad account", () => {
    beforeEach(() => {
      h = buildHarness();
      h.fake.seedAccount("111", "USD");
      h.fake.seedCampaign({ id: "555", accountId: "111", name: "Emergency Roofing", status: "ACTIVE", dailyBudget: 5000 });
    });

    it("lists campaigns for the resolved account", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const out = (await h.executor.execute("metaads.campaigns.list", {}, ctx(p))).output as {
        adAccountId: string;
        campaigns: Array<{ id: string; status: string }>;
      };
      expect(out.adAccountId).toBe("111");
      expect(out.campaigns.find((c) => c.id === "555")?.status).toBe("ACTIVE");
    });

    it("runs a validated insights query with context (§16)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const out = (await h.executor.execute(
        "metaads.insights.query",
        { level: "account", metrics: ["spend", "impressions"], datePreset: "LAST_30_DAYS" },
        ctx(p),
      )).output as { rows: Array<{ spend?: number }>; context: { note: string; currency: string } };
      expect(out.rows[0]!.spend).toBe(123.45);
      expect(out.context.currency).toBe("USD");
      expect(out.context.note).toMatch(/attribution/u);
    });

    it("blocks a campaign mutation without approval (approval gate)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      await expect(
        h.executor.execute("metaads.campaign.update", { campaignId: "555", status: "PAUSED" }, ctx(p)),
      ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
      expect(h.fake.mutations).toBe(0);
    });

    it("pauses a campaign with approval and independently verifies the new state", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const res = await h.executor.execute(
        "metaads.campaign.update",
        { campaignId: "555", status: "PAUSED" },
        ctx(p, true),
      );
      expect((res.output as { requested: { status: string } }).requested.status).toBe("PAUSED");
      expect(h.fake.campaigns.get("555")?.status).toBe("PAUSED");
      expect(h.auditor.entries.some((e) => e.toolId === "metaads.campaign.update" && e.result === "SUCCESS")).toBe(true);
    });

    it("catches a lying API: mutate 'succeeds' but state is unchanged → VERIFICATION_FAILED (§67)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      h.fake.lie = true;
      await expect(
        h.executor.execute("metaads.campaign.update", { campaignId: "555", status: "PAUSED" }, ctx(p, true)),
      ).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
      expect(h.fake.campaigns.get("555")?.status).toBe("ACTIVE");
      expect(h.auditor.entries.some((e) => e.toolId === "metaads.campaign.update" && e.result === "FAILURE")).toBe(true);
    });

    it("raises a budget from $50 to $500 (+900%) with approval and verifies the new amount (§68)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const res = await h.executor.execute(
        "metaads.budget.update",
        { campaignId: "555", newDailyBudget: 500 },
        ctx(p, true),
      );
      const out = res.output as { assessment: { risk: string }; change: { percentChange: number }; requested: { dailyMinor: number } };
      expect(out.assessment.risk).toBe("HIGH");
      expect(Math.round(out.change.percentChange)).toBe(900);
      expect(out.requested.dailyMinor).toBe(50000);
      expect(h.fake.campaigns.get("555")?.dailyBudget).toBe(50000);
    });

    it("blocks an extreme +5000% budget increase even with approval unless explicitly confirmed (§68)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      await expect(
        h.executor.execute("metaads.budget.update", { campaignId: "555", newDailyBudget: 2550 }, ctx(p, true)),
      ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
      expect(h.fake.campaigns.get("555")?.dailyBudget).toBe(5000); // unchanged

      const res = await h.executor.execute(
        "metaads.budget.update",
        { campaignId: "555", newDailyBudget: 2550, confirmLargeChange: true },
        ctx(p, true),
      );
      expect((res.output as { assessment: { risk: string } }).assessment.risk).toBe("BLOCKED");
      expect(h.fake.campaigns.get("555")?.dailyBudget).toBe(255000);
    });

    it("requires the connection scope for a mutation (no silent downgrade §35)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A, { scopes: META_READONLY_SCOPES });
      await expect(
        h.executor.execute("metaads.campaign.update", { campaignId: "555", status: "PAUSED" }, ctx(p, true)),
      ).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
      expect(h.fake.mutations).toBe(0);
    });

    it("plans a campaign read-only, reporting (not inventing) missing inputs (§18)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const out = (await h.executor.execute(
        "metaads.campaign.plan",
        { objective: "OUTCOME_LEADS", name: "Q1 Leads" },
        ctx(p),
      )).output as { executable: boolean; missingRequiredInput: string[] };
      expect(out.executable).toBe(false);
      expect(out.missingRequiredInput).toContain("audience");
      expect(h.fake.mutations).toBe(0);
    });
  });

  describe("ambiguity (§70)", () => {
    beforeEach(() => {
      h = buildHarness();
      h.fake.seedAccount("111", "USD");
      h.fake.seedCampaign({ id: "555", accountId: "111", name: "Spring Sale", status: "ACTIVE" });
      h.fake.seedCampaign({ id: "556", accountId: "111", name: "Spring Sale", status: "ACTIVE" });
    });

    it("returns REQUIRES_INPUT when two campaigns share a name (no mutation)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A);
      const target = await h.service.resolveTarget(p, {});
      await expect(h.service.findCampaignByName(target, "Spring Sale")).rejects.toMatchObject({
        code: "REQUIRES_INPUT",
      });
      expect(h.fake.mutations).toBe(0);
    });
  });

  describe("multiple accessible ad accounts (§11)", () => {
    beforeEach(() => {
      h = buildHarness();
      h.fake.seedAccount("111", "USD");
      h.fake.seedAccount("222", "EUR");
    });

    it("requires explicit account selection — never silently chooses", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A, { accountIds: ["111", "222"] });
      await expect(h.executor.execute("metaads.account.get", {}, ctx(p))).rejects.toMatchObject({
        code: "REQUIRES_INPUT",
      });
    });

    it("resolves a specific account when named explicitly", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A, { accountIds: ["111", "222"] });
      const out = (await h.executor.execute("metaads.account.get", { adAccountId: "222" }, ctx(p))).output as {
        id: string;
        currency: string;
      };
      expect(out.id).toBe("222");
      expect(out.currency).toBe("EUR");
    });

    it("returns NOT_FOUND for an account outside the accessible set", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A, { accountIds: ["111", "222"] });
      await expect(
        h.executor.execute("metaads.account.get", { adAccountId: "999" }, ctx(p)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("tenant + account isolation (§51, §52, §69)", () => {
    beforeEach(() => {
      h = buildHarness();
      h.fake.seedAccount("111", "USD");
      h.fake.seedAccount("222", "USD");
      h.fake.seedCampaign({ id: "555", accountId: "111", name: "A", status: "ACTIVE" });
      h.fake.seedCampaign({ id: "777", accountId: "222", name: "B", status: "ACTIVE" });
    });

    it("prevents cross-tenant use of another org's connection (IDOR → NOT_FOUND, no provider call §69)", async () => {
      await h.connect(ORG_A);
      const aliceConn = (await h.store.listByProvider(ORG_A, META_ADS_PROVIDER_ID))[0]!;
      const mallory = principal(ORG_B);
      await h.connect(ORG_B);
      const before = h.fake.mutations;
      await expect(
        h.executor.execute("metaads.campaigns.list", { connectionId: aliceConn.id }, ctx(mallory)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(h.fake.mutations).toBe(before);
    });

    it("prevents mutating a campaign that belongs to a different account (§52)", async () => {
      const p = principal(ORG_A);
      await h.connect(ORG_A, { accountIds: ["111"] });
      // Campaign 777 lives in account 222, which is not the resolved account 111.
      await expect(
        h.executor.execute("metaads.campaign.update", { adAccountId: "111", campaignId: "777", status: "PAUSED" }, ctx(p, true)),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(h.fake.campaigns.get("777")?.status).toBe("ACTIVE");
    });

    it("surfaces CONNECTION_REQUIRED when the org has no Meta connection", async () => {
      const p = principal(ORG_A);
      await expect(h.executor.execute("metaads.campaigns.list", {}, ctx(p))).rejects.toMatchObject({
        code: "CONNECTION_REQUIRED",
      });
    });
  });
});
