import { afterEach, describe, expect, it } from "vitest";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import { BrowserService, FakeBrowserRuntime, type FakeWorld } from "@super-mcp/browser";
import { HEADERS, signResponse } from "@super-mcp/connector-protocol";
import { AppError } from "@super-mcp/core";
import type { ConnectionFullRow } from "@super-mcp/database";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
  type ExecutionContext,
} from "@super-mcp/registry";
import { CredentialVault, EnvelopeCipher, InMemoryVaultStore } from "@super-mcp/security";
import { routeWordPressOperation } from "./browser/resolver.js";
import { WordPressBrowserOperations, type WordPressOperationApproval } from "./browser/service.js";
import { createWordPressBrowserTools } from "./browser/tools.js";
import { WordPressConnectorClient, type ConnectorTransport } from "./connector-client.js";
import { wordpressProvider } from "./provider.js";
import { WordPressService, type WpConnectionRepo } from "./service.js";

const ORG = "11111111-1111-1111-1111-111111111111";
const ORG_B = "22222222-2222-2222-2222-222222222222";
const USER = "33333333-3333-3333-3333-333333333333";
const CONN = "44444444-4444-4444-4444-444444444444";
const CONN_B = "55555555-5555-5555-5555-555555555555";
const SECRET = "wp-connector-secret";
const CANARY = "s3cret-password-value";
const ORIGIN = "https://example.com";
const PLUGINS = `${ORIGIN}/wp-admin/plugins.php`;
const THEMES = `${ORIGIN}/wp-admin/themes.php`;
const ADMIN = `${ORIGIN}/wp-admin/`;
const SETTINGS = `${ORIGIN}/wp-admin/options-general.php`;
const HEALTH = `${ORIGIN}/wp-admin/site-health.php`;

const PLUGIN_BEFORE = [
  "PLUGIN slug=akismet version=5.0 target=5.1 active=true network=false update=true",
  "PLUGIN slug=hello version=1.7 active=true update=false",
  `password=${CANARY}`,
  "cookie=session-cookie-value",
].join("\n");
const PLUGIN_AFTER = [
  "PLUGIN slug=akismet version=5.1 target=5.1 active=true network=false update=false",
  "PLUGIN slug=hello version=1.7 active=true update=false",
].join("\n");

function principal(org = ORG, role: Principal["role"] = "MANAGER"): Principal {
  return { userId: USER, organizationId: org, role };
}

function grant(partial: Partial<WordPressOperationApproval> & Pick<WordPressOperationApproval, "target" | "currentVersion">): WordPressOperationApproval {
  return {
    approved: true,
    approvalId: "apr-wp-1",
    connectionId: CONN,
    operation: "wordpress.browser.plugins.update",
    executionMode: "BROWSER",
    origin: ORIGIN,
    targetVersion: "5.1",
    ...partial,
  };
}

class ConnStore {
  readonly rows = new Map<string, ConnectionFullRow>();
}

class FakeConnections implements WpConnectionRepo {
  constructor(private readonly store: ConnStore) {}
  async createPairing(): Promise<ConnectionFullRow> {
    throw new Error("unused");
  }
  async getFull(ctx: { organizationId: string }, id: string): Promise<ConnectionFullRow | undefined> {
    const row = this.store.rows.get(id);
    if (!row || row.organization_id !== ctx.organizationId) return undefined;
    return row;
  }
  async findByWebsite(): Promise<ConnectionFullRow[]> {
    return [];
  }
  async markVerified(): Promise<void> {}
}

class CollectingAuditor implements Auditor {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

interface Harness {
  runtime: FakeBrowserRuntime;
  browser: BrowserService;
  ops: WordPressBrowserOperations;
  executor: ToolExecutor;
  store: ConnStore;
  auditor: CollectingAuditor;
  failApi: { value: boolean };
  healthFail: { value: boolean };
  vault: CredentialVault;
  wordpress: WordPressService;
  call(tool: string, input: Record<string, unknown>, ctx?: Partial<ExecutionContext> & { role?: Principal["role"]; org?: string }): Promise<Record<string, unknown>>;
}

function buildHarness(options?: { browserFallback?: boolean; globalOrigins?: readonly string[]; limits?: { actionTimeoutMs: number } }): Harness {
  const world: FakeWorld = { redirects: new Map(), pages: new Map() };
  world.pages.set(ADMIN, { title: "Dashboard", text: "WordPress Admin\nNOTICE kind=info text=Welcome" });
  world.pages.set(PLUGINS, {
    title: "Plugins",
    text: PLUGIN_BEFORE,
    elements: [{ role: "button", name: "Update plugin akismet", tag: "button", click: { text: PLUGIN_AFTER } }],
  });
  world.pages.set(THEMES, {
    title: "Themes",
    text: "THEME slug=twentytwentyfour version=1.0 target=1.1 active=false update=true",
    elements: [{
      role: "button",
      name: "Update theme twentytwentyfour",
      tag: "button",
      click: { text: "THEME slug=twentytwentyfour version=1.1 target=1.1 active=false update=false" },
    }],
  });
  world.pages.set(SETTINGS, {
    title: "General Settings",
    text: "WordPress Admin\nSETTING key=blogname value=Example\nSETTING key=timezone_string value=UTC\nSETTING key=auth_key value=super-secret-key\nSETTING key=mailserver_pass value=nope",
  });
  world.pages.set(HEALTH, {
    title: "Site Health",
    text: "WordPress Admin\nHEALTH wp=6.6 php=8.2 pluginUpdates=2 themeUpdates=1 status=ok issues=None",
  });
  const runtime = new FakeBrowserRuntime(world);
  const browser = new BrowserService({
    runtime,
    caps: { maxSessionsPerActor: 5, maxSessionsPerTenant: 10, maxSessionsGlobal: 20 },
  });
  const store = new ConnStore();
  const failApi = { value: false };
  const healthFail = { value: false };
  const transport: ConnectorTransport = {
    async send(req) {
      if (failApi.value) throw new Error("connector down");
      const requested = JSON.parse(req.body) as { op: string };
      const data = requested.op === "health.check"
        ? {
            checks: [{ id: "core", status: healthFail.value ? "FAIL" : "PASS", label: "Core" }],
            generatedAt: new Date().toISOString(),
          }
        : {
            siteUrl: ORIGIN,
            wpVersion: "6.6",
            phpVersion: "8.2",
            connectorVersion: "1.0.0",
            siteIdentity: "site-1",
          };
      const signed = signResponse({
        secret: SECRET,
        connectionId: req.headers[HEADERS.connection] ?? "",
        requestNonce: req.headers[HEADERS.nonce] ?? "",
        status: 200,
        body: { ok: true, data },
      });
      return { status: 200, headers: signed.headers, body: signed.rawBody };
    },
  };
  const vault = new CredentialVault(new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }), new InMemoryVaultStore());
  const wordpress = new WordPressService({
    websites: { async get() { return undefined; } },
    wpConnections: new FakeConnections(store),
    pairing: { async create() { throw new Error("unused"); } },
    connectorAdmin: {
      async consumePairing() { throw new Error("unused"); },
      async activateConnection() {},
      async getConnectorAuth() { return undefined; },
      async recordHeartbeat() {},
    },
    vault,
    client: new WordPressConnectorClient({ transport, ssrf: { allowHosts: ["example.com", "example.org"] } }),
  });
  const ops = new WordPressBrowserOperations({
    wordpress,
    browser,
    browserFallback: options?.browserFallback,
    globalOrigins: options?.globalOrigins,
    harnessHosts: ["example.com", "example.org", "evil.example.com"],
    limits: {
      maxSessionsPerActor: 5,
      maxSessionsPerTenant: 10,
      maxSessionsGlobal: 20,
      ...(options?.limits ?? {}),
    },
  });
  const registry = new ToolRegistry();
  const providers = new ProviderRegistry();
  providers.register(wordpressProvider);
  for (const tool of createWordPressBrowserTools(ops)) registry.registerTool(tool);
  const auditor = new CollectingAuditor();
  const connections: ConnectionChecker = {
    async check(organizationId) {
      const rows = [...store.rows.values()].filter((row) => row.organization_id === organizationId && row.status === "CONNECTED");
      return { connected: rows.length > 0, scopes: [...new Set(rows.flatMap((row) => row.scopes))] };
    },
  };
  const executor = new ToolExecutor({ registry, providers, authz: new AuthorizationService(), connections, auditor });
  return {
    runtime,
    browser,
    ops,
    executor,
    store,
    auditor,
    failApi,
    healthFail,
    vault,
    wordpress,
    call(tool, input, ctx) {
      const org = ctx?.org ?? ORG;
      const role = ctx?.role ?? "MANAGER";
      const context: ExecutionContext = {
        principal: principal(org, role),
        requestId: "req-wp-browser",
        executionId: "exec-wp-browser",
        ...(ctx?.approval ? { approval: ctx.approval } : {}),
      };
      return executor.execute(tool, input, context).then((result) => result.output as Record<string, unknown>);
    },
  };
}

async function seed(h: Harness, input?: { id?: string; org?: string; siteUrl?: string; scopes?: string[]; capabilities?: string[] }): Promise<string> {
  const id = input?.id ?? CONN;
  const org = input?.org ?? ORG;
  const credential = await h.vault.store_({ organizationId: org, ref: `wp-${org}-${id}`, secret: SECRET });
  h.store.rows.set(id, {
    id,
    organization_id: org,
    user_id: USER,
    provider_id: "wordpress",
    status: "CONNECTED",
    account: { siteUrl: input?.siteUrl ?? ORIGIN, capabilities: input?.capabilities ?? ["site.info", "health.check"] },
    scopes: input?.scopes ?? ["wp.site.read", "wp.health.read"],
    credential_id: credential,
    connector_version: "1.0.0",
    last_heartbeat: null,
    failed_auth_count: 0,
    paired_at: new Date().toISOString(),
    last_verified_at: null,
    last_error: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  return id;
}

describe("WordPress API-first routing", () => {
  it("selects the API when the capability and scope exist, even if the browser is available", () => {
    const plan = routeWordPressOperation({
      operation: "wordpress.browser.connection.test",
      capabilities: ["site.info"],
      scopes: ["wp.site.read"],
      browserFallback: true,
    });
    expect(plan.mode).toBe("API");
    expect(plan.reason).toContain("API");
  });

  it("does not use the browser to bypass a missing API scope", () => {
    expect(() => routeWordPressOperation({
      operation: "wordpress.browser.site.health.read",
      capabilities: ["health.check"],
      scopes: [],
      browserFallback: true,
    })).toThrow(AppError);
    try {
      routeWordPressOperation({
        operation: "wordpress.browser.site.health.read",
        capabilities: ["health.check"],
        scopes: [],
        browserFallback: true,
      });
    } catch (error) {
      expect((error as AppError).code).toBe("SCOPE_REQUIRED");
    }
  });

  it("uses the browser only when the API capability is absent and fallback is registered", () => {
    const plan = routeWordPressOperation({
      operation: "wordpress.browser.plugins.list",
      capabilities: ["site.info", "health.check"],
      scopes: ["wp.site.read", "wp.health.read"],
      browserFallback: true,
    });
    expect(plan.mode).toBe("BROWSER");
    expect(() => routeWordPressOperation({
      operation: "wordpress.browser.plugins.install",
      capabilities: [],
      scopes: [],
      browserFallback: true,
    })).toThrow(expect.objectContaining({ code: "CAPABILITY_NOT_SUPPORTED" }));
  });
});

describe("verified WordPress browser operations", () => {
  let h: Harness;
  afterEach(async () => {
    await h?.browser.shutdown();
  });

  it("uses the API for connection test and health when the connector can do the work", async () => {
    h = buildHarness();
    await seed(h);
    const tested = await h.call("wordpress.browser.connection.test", { connectionId: CONN });
    const health = await h.call("wordpress.browser.site.health.read", { connectionId: CONN });
    expect(tested.executionMode).toBe("API");
    expect(health.executionMode).toBe("API");
    expect(h.runtime.launchCount).toBe(0);
    expect(JSON.stringify(tested)).not.toContain(SECRET);
  });

  it("falls back to the browser when the API capability is not advertised", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [], scopes: ["wp.site.read", "wp.health.read"] });
    const tested = await h.call("wordpress.browser.connection.test", { connectionId: CONN });
    const health = await h.call("wordpress.browser.site.health.read", { connectionId: CONN });
    expect(tested.executionMode).toBe("BROWSER");
    expect(tested.outcome).toBe("wordpress_admin");
    expect(health.executionMode).toBe("BROWSER");
    expect(health.health).toMatchObject({ wpVersion: "6.6", pluginUpdateCount: 2 });
  });

  it("keeps an API failure on the API path", async () => {
    h = buildHarness();
    await seed(h);
    h.failApi.value = true;
    await expect(h.call("wordpress.browser.connection.test", { connectionId: CONN })).rejects.toMatchObject({ code: "REMOTE_ERROR" });
    expect(h.runtime.launchCount).toBe(0);
  });

  it("blocks a missing API scope before opening a browser", async () => {
    h = buildHarness();
    await seed(h, { scopes: [] });
    await expect(h.call("wordpress.browser.connection.test", { connectionId: CONN })).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
    await expect(h.call("wordpress.browser.site.health.read", { connectionId: CONN })).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
    expect(h.runtime.launchCount).toBe(0);
  });

  it("reads plugins, themes, settings, and the dashboard without secrets", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [] });
    const plugins = await h.call("wordpress.browser.plugins.list", { connectionId: CONN });
    const plugin = await h.call("wordpress.browser.plugins.inspect", { connectionId: CONN, plugin: "akismet" });
    const themes = await h.call("wordpress.browser.themes.list", { connectionId: CONN });
    const settings = await h.call("wordpress.browser.settings.read", { connectionId: CONN });
    const dashboard = await h.call("wordpress.browser.dashboard.read", { connectionId: CONN });
    expect(plugins.executionMode).toBe("BROWSER");
    expect(plugin.plugin).toMatchObject({ slug: "akismet", version: "5.0", updateAvailable: true, networkActive: false });
    expect(themes.themes).toEqual([expect.objectContaining({ slug: "twentytwentyfour", active: false })]);
    expect(settings.settings).toEqual([
      { key: "blogname", value: "Example" },
      { key: "timezone_string", value: "UTC" },
    ]);
    expect(dashboard.notices).toEqual([{ kind: "info", text: "Welcome" }]);
    const packed = JSON.stringify({ plugins, plugin, settings, dashboard, audit: h.ops.auditEvents });
    expect(packed).not.toContain(CANARY);
    expect(packed).not.toContain("session-cookie-value");
    expect(packed).not.toContain("super-secret-key");
  });

  it("rejects a caller-supplied admin URL, script, or selector", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [] });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN, adminUrl: "https://evil.example.com/wp-admin/" })).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN, script: "page.click('x')" })).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN, selector: "#update" })).rejects.toMatchObject({ code: "BLOCKED" });
    expect(h.runtime.launchCount).toBe(0);
  });

  it("does not follow another site, a sibling host, or a private redirect", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [] });
    h.runtime.world.redirects.set(PLUGINS, [PLUGINS, "https://example.org/wp-admin/plugins.php"]);
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_ORIGIN_BLOCKED" });
    h.runtime.world.redirects.set(PLUGINS, [PLUGINS, "https://evil.example.com/wp-admin/"]);
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_ORIGIN_BLOCKED" });
    h.runtime.world.redirects.set(PLUGINS, [PLUGINS, "http://127.0.0.1/secret"]);
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_SSRF_BLOCKED" });
  });

  it("does not widen the global browser origin policy", async () => {
    h = buildHarness({ globalOrigins: ["https://example.org"] });
    await seed(h, { capabilities: [] });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_ORIGIN_BLOCKED" });
    expect(h.runtime.launchCount).toBe(0);
  });

  it("refuses HTTP admin sessions and an unrecognized application", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [], siteUrl: "http://example.com" });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_NAVIGATION_BLOCKED" });
    h.store.rows.get(CONN)!.account = { siteUrl: ORIGIN, capabilities: [] };
    h.runtime.world.redirects.set(ADMIN, [`${ORIGIN}/`]);
    h.runtime.world.pages.set(`${ORIGIN}/`, { title: "Example Domain", text: "Hello" });
    await expect(h.call("wordpress.browser.dashboard.read", { connectionId: CONN })).rejects.toMatchObject({ code: "CAPABILITY_NOT_SUPPORTED" });
  });

  it("stops for login, access denial, CAPTCHA, and MFA", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [], scopes: ["wp.site.read", "wp.health.read"] });
    h.runtime.world.redirects.set(ADMIN, [`${ORIGIN}/wp-login.php?redirect=1`]);
    h.runtime.world.pages.set(`${ORIGIN}/wp-login.php?redirect=1`, { title: "Log In", text: "Log In" });
    await expect(h.call("wordpress.browser.connection.test", { connectionId: CONN })).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
    h.runtime.world.redirects.delete(ADMIN);
    h.runtime.world.pages.set(ADMIN, { title: "Dashboard", text: "Sorry, you are not allowed to access this page." });
    await expect(h.call("wordpress.browser.dashboard.read", { connectionId: CONN })).rejects.toMatchObject({ code: "FORBIDDEN" });
    h.runtime.world.pages.set(ADMIN, { title: "Dashboard", text: "WordPress Admin\nCAPTCHA required" });
    await expect(h.call("wordpress.browser.dashboard.read", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_HUMAN_ACTION_REQUIRED" });
    h.runtime.world.pages.set(ADMIN, { title: "Dashboard", text: "WordPress Admin\nTwo-Factor Authentication" });
    await expect(h.call("wordpress.browser.dashboard.read", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_HUMAN_ACTION_REQUIRED" });
    expect(JSON.stringify(h.auditor.entries)).not.toContain("redirect=1");
  });

  it("isolates connections and sessions by tenant and site", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [] });
    await seed(h, { id: CONN_B, org: ORG_B, siteUrl: "https://example.org", capabilities: [] });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN }, { org: ORG_B })).rejects.toMatchObject({ code: "NOT_FOUND" });
    h.runtime.world.pages.set(ADMIN, { title: "Dashboard", text: "WordPress Admin\nCAPTCHA required" });
    await expect(h.call("wordpress.browser.dashboard.read", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_HUMAN_ACTION_REQUIRED" });
    const retained = [...h.ops.operations.values()].find((item) => item.sessionId);
    expect(retained?.sessionId).toBeTruthy();
    await seed(h, { id: "66666666-6666-6666-6666-666666666666", siteUrl: "https://example.org", capabilities: [] });
    await expect(h.call("wordpress.browser.plugins.list", {
      connectionId: "66666666-6666-6666-6666-666666666666",
      sessionId: retained!.sessionId,
    })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN_B, sessionId: retained!.sessionId }, { org: ORG_B })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("verifies a browser update from the page when the health API is unavailable", async () => {
    h = buildHarness();
    await seed(h, { capabilities: [], scopes: ["wp.site.read"] });
    const updated = await h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      approval: grant({ target: "akismet", currentVersion: "5.0" }),
    });
    expect(updated.verification).toBe("BROWSER");
    const verified = await h.call("wordpress.browser.operation.verify", { connectionId: CONN, operationId: String(updated.operationId) });
    expect(verified.verification).toBe("BROWSER");
    expect(verified.verified).toBe(true);
    expect(h.ops.mutationCount).toBe(1);
    await expect(h.call("wordpress.browser.plugins.inspect", { connectionId: CONN, plugin: "missing" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const skipped = await h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "hello" }, {
      approval: grant({ target: "hello", currentVersion: "1.7", targetVersion: "1.7" }),
    });
    expect(skipped.verificationState).toBe("NO_UPDATE_REQUIRED");
    expect(h.ops.mutationCount).toBe(1);
  });

  it("updates one plugin and verifies it through the WordPress API", async () => {
    h = buildHarness();
    await seed(h);
    const approval = grant({ target: "akismet", currentVersion: "5.0" });
    const updated = await h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, { approval });
    expect(updated.executionMode).toBe("BROWSER");
    expect(updated.verification).toBe("WORDPRESS_API");
    expect(updated.version).toBe("5.1");
    expect(updated.activated).toBe(false);
    expect(updated.provenance).toMatchObject({ execution: "BROWSER", verification: "WORDPRESS_API" });
    const again = await h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, { approval });
    expect(again.operationId).toBe(updated.operationId);
    expect(h.ops.mutationCount).toBe(1);
    const verified = await h.call("wordpress.browser.operation.verify", { connectionId: CONN, operationId: String(updated.operationId) });
    expect(verified.verified).toBe(true);
    expect(verified.verification).toBe("WORDPRESS_API");
    expect(h.ops.mutationCount).toBe(1);
  });

  it("requires approval, a fresh snapshot, and a unique plugin", async () => {
    h = buildHarness();
    await seed(h);
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      approval: grant({ target: "akismet", currentVersion: "4.0" }),
    })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      approval: grant({ target: "akismet", currentVersion: "5.0", executionMode: "API" }),
    })).rejects.toMatchObject({ code: "CONFLICT" });
    h.runtime.world.pages.set(PLUGINS, {
      title: "Plugins",
      text: `${PLUGIN_BEFORE}\nPLUGIN slug=akismet version=5.0 target=5.1 active=true update=true`,
      elements: [],
    });
    await expect(h.call("wordpress.browser.plugins.inspect", { connectionId: CONN, plugin: "akismet" })).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
    expect(h.ops.mutationCount).toBe(0);
  });

  it("fails verification when the click does not change the plugin or the API disagrees", async () => {
    h = buildHarness();
    await seed(h);
    const page = h.runtime.world.pages.get(PLUGINS)!;
    page.elements = [{ role: "button", name: "Update plugin akismet", tag: "button", click: { text: PLUGIN_BEFORE } }];
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      approval: grant({ target: "akismet", currentVersion: "5.0" }),
    })).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    expect(h.ops.mutationCount).toBe(1);
    page.elements = [{ role: "button", name: "Update plugin akismet", tag: "button", click: { text: PLUGIN_AFTER } }];
    page.text = PLUGIN_BEFORE;
    h.healthFail.value = true;
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      approval: grant({ target: "akismet", currentVersion: "5.0", approvalId: "apr-wp-2" }),
    })).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    expect(h.ops.mutationCount).toBe(2);
  });

  it("detects maintenance and fatal errors and does not click again", async () => {
    h = buildHarness();
    await seed(h);
    const page = h.runtime.world.pages.get(PLUGINS)!;
    page.elements = [{ role: "button", name: "Update plugin akismet", tag: "button", click: { text: "Briefly unavailable for scheduled maintenance." } }];
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      approval: grant({ target: "akismet", currentVersion: "5.0" }),
    })).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    page.elements = [{ role: "button", name: "Update plugin akismet", tag: "button", click: { text: "There has been a critical error on this website." } }];
    page.text = PLUGIN_BEFORE;
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      approval: grant({ target: "akismet", currentVersion: "5.0", approvalId: "apr-wp-3" }),
    })).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    expect(h.ops.mutationCount).toBe(2);
  });

  it("updates a theme without activating it", async () => {
    h = buildHarness();
    await seed(h);
    const updated = await h.call("wordpress.browser.themes.update", { connectionId: CONN, theme: "twentytwentyfour" }, {
      approval: grant({
        operation: "wordpress.browser.themes.update",
        target: "twentytwentyfour",
        currentVersion: "1.0",
        targetVersion: "1.1",
      }),
    });
    expect(updated.executionMode).toBe("BROWSER");
    expect(updated.version).toBe("1.1");
    expect(updated.active).toBe(false);
    expect(updated.activated).toBe(false);
    const page = h.runtime.world.pages.get(THEMES)!;
    page.text = "THEME slug=twentytwentyfour version=1.0 target=1.2 active=false update=true";
    page.elements = [{
      role: "button",
      name: "Update theme twentytwentyfour",
      tag: "button",
      click: { text: "THEME slug=twentytwentyfour version=1.2 target=1.2 active=true update=false" },
    }];
    await expect(h.call("wordpress.browser.themes.update", { connectionId: CONN, theme: "twentytwentyfour" }, {
      approval: grant({
        operation: "wordpress.browser.themes.update",
        target: "twentytwentyfour",
        currentVersion: "1.0",
        targetVersion: "1.2",
        approvalId: "apr-theme-2",
      }),
    })).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
  });

  it("returns the stored mutation instead of clicking twice, and blocks a second concurrent mutation", async () => {
    h = buildHarness();
    await seed(h);
    const approval = grant({ target: "akismet", currentVersion: "5.0" });
    h.runtime.delayMs = 40;
    const [first, second] = await Promise.allSettled([
      h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, { approval }),
      h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "hello" }, {
        approval: grant({ target: "hello", currentVersion: "1.7", targetVersion: "1.7", approvalId: "apr-hello" }),
      }),
    ]);
    h.runtime.delayMs = 0;
    const codes = [first, second].map((item) => item.status === "rejected" ? (item.reason as AppError).code : "OK");
    expect(codes.filter((code) => code === "OK")).toHaveLength(1);
    expect(codes).toContain("CONFLICT");
    expect(h.ops.mutationCount).toBeLessThanOrEqual(1);
  });

  it("does not run when the caller lacks the browser permission", async () => {
    h = buildHarness();
    await seed(h);
    await expect(h.call("wordpress.browser.plugins.update", { connectionId: CONN, plugin: "akismet" }, {
      role: "OPERATOR",
      approval: grant({ target: "akismet", currentVersion: "5.0" }),
    })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN }, { role: "VIEWER" })).resolves.toMatchObject({ executionMode: "BROWSER" });
  });

  it("leaves installation, deletion, users, files, cron, and settings writes unsupported", async () => {
    h = buildHarness();
    await seed(h);
    for (const tool of [
      "wordpress.browser.plugins.install",
      "wordpress.browser.plugins.delete",
      "wordpress.browser.themes.delete",
      "wordpress.browser.themes.activate",
      "wordpress.browser.settings.update",
      "wordpress.browser.users.create",
      "wordpress.browser.files.edit",
      "wordpress.browser.database.query",
      "wordpress.browser.cron.run",
    ]) {
      await expect(h.call(tool, { connectionId: CONN })).rejects.toMatchObject({ code: "CAPABILITY_NOT_SUPPORTED" });
    }
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN, action: "install" })).rejects.toMatchObject({ code: "CAPABILITY_NOT_SUPPORTED" });
  });

  it("does not open the browser when fallback is disabled and no API exists", async () => {
    h = buildHarness({ browserFallback: false });
    await seed(h, { capabilities: [] });
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN })).rejects.toMatchObject({ code: "CAPABILITY_NOT_SUPPORTED" });
    expect(h.runtime.launchCount).toBe(0);
  });

  it("maps a dead browser runtime and a navigation timeout", async () => {
    h = buildHarness({ limits: { actionTimeoutMs: 1_000 } });
    await seed(h, { capabilities: [] });
    h.runtime.delayMs = 1_500;
    await expect(h.call("wordpress.browser.plugins.list", { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_ACTION_TIMEOUT" });
    h.runtime.delayMs = 0;
    await h.browser.shutdown();
    const dead = new BrowserService({ runtime: { async launch() { throw new Error("down"); } } });
    const ops = new WordPressBrowserOperations({
      wordpress: h.wordpress,
      browser: dead,
      harnessHosts: ["example.com"],
    });
    await expect(ops.pluginsList(principal(), { connectionId: CONN })).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
  });
});
