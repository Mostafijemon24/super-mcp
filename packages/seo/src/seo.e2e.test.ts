import { beforeEach, describe, expect, it } from "vitest";
import { ConnectionStatus, prefixedId, ProviderStatus } from "@super-mcp/core";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import {
  ConnectionManager,
  InMemoryConnectionStore,
  InMemoryPendingAuthorizationStore,
  type Connection,
  type TokenSet,
} from "@super-mcp/connections";
import { CredentialVault, EnvelopeCipher, InMemoryVaultStore } from "@super-mcp/security";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
  type ExecutionContext,
} from "@super-mcp/registry";
import type { FetchHttpRequest, FetchHttpResponse, HttpTransport } from "./fetcher.js";
import { WebsiteSEOProvider } from "./website-provider.js";
import { SeoService, type SeoWebsiteRef, type WebsiteResolver } from "./service.js";
import { createSeoTools } from "./tools.js";
import { SearchConsoleClient, SearchConsoleOAuthProvider, type ScHttpRequest, type ScHttpResponse, type SearchConsoleTransport } from "./search-console.js";
import { SEARCH_CONSOLE_OAUTH_SCOPE, SEARCH_CONSOLE_PROVIDER_ID, SEO_WEBSITE_PROVIDER_ID } from "./scopes.js";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const ORG_SCOPE = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const ORG_MULTI = "dddddddd-dddd-dddd-dddd-dddddddddddd";

const GOOD_HTML = `<!doctype html><html><head>
  <title>Example Home Page</title>
  <meta name="description" content="A good, sufficiently long description for the Example homepage." />
  <link rel="canonical" href="https://example.com/" />
  <meta name="robots" content="index,follow" />
  <script type="application/ld+json">{"@type":"Organization","name":"Example"}</script>
</head><body><h1>Welcome</h1><a href="/about">About</a><p>${"content ".repeat(120)}</p></body></html>`;

const ROBOTS = `User-agent: *\nDisallow: /private\nSitemap: https://example.com/sitemap.xml`;
const SITEMAP = `<?xml version="1.0"?><urlset><url><loc>https://example.com/</loc></url></urlset>`;

/** Website transport: serves fixtures by path. */
class WebsiteTransport implements HttpTransport {
  async send(req: FetchHttpRequest): Promise<FetchHttpResponse> {
    if (req.url.endsWith("/robots.txt")) return { status: 200, headers: { "content-type": "text/plain" }, body: ROBOTS };
    if (req.url.includes("/sitemap.xml")) return { status: 200, headers: { "content-type": "application/xml" }, body: SITEMAP };
    return { status: 200, headers: { "content-type": "text/html" }, body: GOOD_HTML };
  }
}

class InMemoryWebsiteResolver implements WebsiteResolver {
  private readonly rows = new Map<string, SeoWebsiteRef>();
  add(ref: SeoWebsiteRef): void {
    this.rows.set(ref.id, ref);
  }
  async get(principal: Principal, websiteId: string): Promise<SeoWebsiteRef | undefined> {
    const r = this.rows.get(websiteId);
    return r && r.organizationId === principal.organizationId ? r : undefined;
  }
  async list(principal: Principal): Promise<SeoWebsiteRef[]> {
    return [...this.rows.values()].filter((r) => r.organizationId === principal.organizationId);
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

/** Fake Search Console transport (sites list + searchAnalytics). */
class FakeSc implements SearchConsoleTransport {
  constructor(private readonly properties: string[]) {}
  async send(req: ScHttpRequest): Promise<ScHttpResponse> {
    const ok = (b: unknown): ScHttpResponse => ({ status: 200, headers: {}, body: JSON.stringify(b) });
    if (req.url.includes("searchAnalytics/query")) {
      return ok({ rows: [{ keys: ["buy shoes"], clicks: 12, impressions: 340, ctr: 0.035, position: 4.2 }] });
    }
    if (req.url.endsWith("/webmasters/v3/sites")) {
      return ok({ siteEntry: this.properties.map((p) => ({ siteUrl: p, permissionLevel: "siteOwner" })) });
    }
    return { status: 404, headers: {}, body: "{}" };
  }
}

function principal(org: string): Principal {
  return { userId: "11111111-1111-1111-1111-111111111111", organizationId: org, role: "MANAGER" };
}

function ctx(p: Principal): ExecutionContext {
  return { principal: p, requestId: prefixedId("req"), executionId: prefixedId("exec") };
}

describe("SEO vertical — end-to-end through ToolExecutor (§63, §64)", () => {
  let registry: ToolRegistry;
  let providers: ProviderRegistry;
  let executor: ToolExecutor;
  let auditor: CollectingAuditor;
  let store: InMemoryConnectionStore;
  let connections: ConnectionManager;
  let vault: CredentialVault;

  async function createScConnection(org: string, properties: string[], scopes: string[]): Promise<string> {
    const id = prefixedId("conn");
    const token: TokenSet = { accessToken: "at", tokenType: "Bearer", expiresAt: Math.floor(Date.now() / 1000) + 3600, scopes };
    const credentialId = await vault.store_({ organizationId: org, ref: `connection:${id}`, secret: JSON.stringify(token) });
    const now = new Date().toISOString();
    const connection: Connection = {
      id,
      organizationId: org,
      userId: "11111111-1111-1111-1111-111111111111",
      providerId: SEARCH_CONSOLE_PROVIDER_ID,
      status: ConnectionStatus.CONNECTED,
      account: { accountId: properties[0] ?? "x", properties: properties.map((p) => ({ siteUrl: p, type: p.startsWith("sc-domain:") ? "DOMAIN" : "URL_PREFIX" })) } as unknown as Connection["account"],
      scopes,
      credentialId,
      createdAt: now,
      updatedAt: now,
    };
    await store.create(connection);
    return id;
  }

  beforeEach(async () => {
    const websites = new InMemoryWebsiteResolver();
    websites.add({ id: "w-a", url: "https://example.com", organizationId: ORG_A });
    websites.add({ id: "w-b", url: "https://orgb.test", organizationId: ORG_B });

    const website = new WebsiteSEOProvider({
      transport: new WebsiteTransport(),
      fetchOptions: { resolver: async () => ["93.184.216.34"] },
    });

    store = new InMemoryConnectionStore();
    vault = new CredentialVault(new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }), new InMemoryVaultStore());
    connections = new ConnectionManager({
      connections: store,
      pending: new InMemoryPendingAuthorizationStore(),
      vault,
      defaultRedirectUri: "https://mcp/cb",
    });
    const scClient = new SearchConsoleClient({ transport: new FakeSc(["sc-domain:example.com"]) });
    connections.registerProvider(new SearchConsoleOAuthProvider({ clientId: "cid", client: scClient }));

    const service = new SeoService({ websites, website, connections, searchConsole: scClient });

    registry = new ToolRegistry();
    for (const t of createSeoTools(service)) registry.registerTool(t);
    providers = new ProviderRegistry();
    providers.register({ id: SEO_WEBSITE_PROVIDER_ID, name: "Website SEO", version: "1.0.0", category: "SEO", capabilities: [] }, ProviderStatus.HEALTHY);
    providers.register({ id: SEARCH_CONSOLE_PROVIDER_ID, name: "SC", version: "1.0.0", category: "SEO", capabilities: [] }, ProviderStatus.HEALTHY);
    // Note: pagespeed intentionally NOT registered (not configured in this test).

    auditor = new CollectingAuditor();
    executor = new ToolExecutor({
      registry,
      providers,
      authz: new AuthorizationService(),
      connections: new StoreChecker(store),
      auditor,
    });
  });

  it("Scenario 1: website audit collects evidence, analyzes, and audits — no mutation", async () => {
    const p = principal(ORG_A);
    const res = (await executor.execute("seo.website.audit", { websiteId: "w-a" }, ctx(p))).output as {
      score: { value: number }; findings: unknown[]; sources: string[];
    };
    expect(res.score.value).toBeGreaterThan(0);
    expect(Array.isArray(res.findings)).toBe(true);
    expect(res.sources).toContain("WEBSITE_HTML");
    expect(auditor.entries.at(-1)).toMatchObject({ toolId: "seo.website.audit", result: "SUCCESS" });
  });

  it("Scenario 5: page.analyze refuses an off-domain URL (TARGET_NOT_ALLOWED)", async () => {
    const p = principal(ORG_A);
    await expect(
      executor.execute("seo.page.analyze", { websiteId: "w-a", url: "https://attacker.com/x" }, ctx(p)),
    ).rejects.toMatchObject({ code: "VALIDATION", details: { reason: "target_not_allowed" } });
  });

  it("Scenario 4: action.plan is read-only (no executable actions)", async () => {
    const p = principal(ORG_A);
    const plan = (await executor.execute("seo.action.plan", { websiteId: "w-a" }, ctx(p))).output as {
      actions: Array<{ executable: boolean }>;
    };
    expect(plan.actions.every((a) => a.executable === false)).toBe(true);
  });

  it("Scenario 3: Search Console queries return normalized rows", async () => {
    await createScConnection(ORG_A, ["sc-domain:example.com"], [SEARCH_CONSOLE_OAUTH_SCOPE]);
    const p = principal(ORG_A);
    const out = (await executor.execute(
      "seo.search-console.queries",
      { startDate: "2026-01-01", endDate: "2026-01-31" },
      ctx(p),
    )).output as { property: string; rows: Array<{ query: string; clicks: number }> };
    expect(out.property).toBe("sc-domain:example.com");
    expect(out.rows[0]).toMatchObject({ query: "buy shoes", clicks: 12 });
  });

  it("Search Console requires a connection (CONNECTION_REQUIRED) when none exists", async () => {
    const p = principal(ORG_B);
    await expect(
      executor.execute("seo.search-console.queries", { startDate: "2026-01-01", endDate: "2026-01-31" }, ctx(p)),
    ).rejects.toMatchObject({ code: "CONNECTION_REQUIRED" });
  });

  it("missing SC scope → SCOPE_REQUIRED (no silent downgrade)", async () => {
    await createScConnection(ORG_SCOPE, ["sc-domain:example.com"], []); // connected but no scope
    const p = principal(ORG_SCOPE);
    await expect(
      executor.execute("seo.search-console.queries", { startDate: "2026-01-01", endDate: "2026-01-31" }, ctx(p)),
    ).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
  });

  it("ambiguous SC property → REQUIRES_INPUT (never silently chosen)", async () => {
    await createScConnection(ORG_MULTI, ["sc-domain:a.com", "https://b.com/"], [SEARCH_CONSOLE_OAUTH_SCOPE]);
    const p = principal(ORG_MULTI);
    await expect(
      executor.execute("seo.search-console.queries", { startDate: "2026-01-01", endDate: "2026-01-31" }, ctx(p)),
    ).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
  });

  it("cross-tenant website access returns NOT_FOUND (IDOR-safe)", async () => {
    const p = principal(ORG_B);
    await expect(executor.execute("seo.website.audit", { websiteId: "w-a" }, ctx(p))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("performance.check without the PageSpeed provider → PROVIDER_UNAVAILABLE (never faked)", async () => {
    const p = principal(ORG_A);
    await expect(
      executor.execute("seo.performance.check", { websiteId: "w-a" }, ctx(p)),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("indexation.check keeps technical vs observed separate", async () => {
    const p = principal(ORG_A);
    const out = (await executor.execute("seo.indexation.check", { websiteId: "w-a" }, ctx(p))).output as {
      technicalIndexability: string; observedGoogleIndexation: string;
    };
    expect(out.technicalIndexability).toBe("PASS");
    expect(out.observedGoogleIndexation).toBe("UNKNOWN");
  });
});
