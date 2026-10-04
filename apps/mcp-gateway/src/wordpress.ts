import { env } from "@super-mcp/core";
import {
  AuditRepository,
  ConnectorAdminRepository,
  Database,
  MembershipRepository,
  PairingRepository,
  PgVaultStore,
  WebsiteRepository,
  WordPressConnectionRepository,
  loadDatabaseConfig,
} from "@super-mcp/database";
import { CredentialVault, EnvelopeCipher } from "@super-mcp/security";
import { AuthorizationService } from "@super-mcp/authorization";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
} from "@super-mcp/registry";
import { BrowserService, PlaywrightBrowserRuntime } from "@super-mcp/browser";
import {
  WordPressBrowserOperations,
  WordPressConnectorClient,
  WordPressService,
  createWordPressBrowserTools,
  createWordPressTools,
  wordpressProvider,
} from "@super-mcp/wordpress";
import { createDbPrincipalResolver, type PrincipalResolver } from "./principal.js";

/**
 * Composition root for the WordPress vertical (§8). Wires real Postgres-backed
 * repositories, the credential vault, the connector client, the registry, and a
 * DB-backed ConnectionChecker + Auditor into a single executor. This is the
 * reference wiring every future provider will mirror.
 */
export interface WordPressGateway {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
  readonly executor: ToolExecutor;
  readonly service: WordPressService;
  readonly resolvePrincipal: PrincipalResolver;
  close(): Promise<void>;
}

/** WordPress is wired only when a database + master key are configured. */
export function isWordPressConfigured(): boolean {
  return Boolean(env.optional("DATABASE_URL") && env.optional("MASTER_ENCRYPTION_KEY"));
}

/** Org-level connection availability gate (owner read, explicit org filter). */
class DbConnectionChecker implements ConnectionChecker {
  constructor(private readonly owner: Database) {}
  async check(
    organizationId: string,
    providerId: string,
  ): Promise<{ connected: boolean; scopes: readonly string[] }> {
    const rows = await this.owner.query<{ scopes: string[] }>(
      `SELECT scopes FROM connections
        WHERE organization_id = $1 AND provider_id = $2 AND status = 'CONNECTED'`,
      [organizationId, providerId],
    );
    const scopes = new Set<string>();
    for (const r of rows) for (const s of r.scopes ?? []) scopes.add(s);
    return { connected: rows.length > 0, scopes: [...scopes] };
  }
}

/** Persists every tool execution to the append-only audit log (§20, §69). */
class DbAuditor implements Auditor {
  constructor(private readonly audits: AuditRepository) {}
  async record(entry: AuditEntry): Promise<void> {
    await this.audits.record(
      { userId: entry.actorUserId, organizationId: entry.organizationId },
      {
        resource: `tool:${entry.toolId}`,
        action: "execute",
        result: entry.result,
        risk: entry.riskLevel,
        requestId: entry.requestId,
        details: {
          toolVersion: entry.toolVersion,
          decision: entry.decision,
          durationMs: entry.durationMs,
          ...(entry.providerId ? { providerId: entry.providerId } : {}),
          ...(entry.error ? { error: entry.error } : {}),
        },
      },
    );
  }
}

export function buildWordPressGateway(baseRegistry: ToolRegistry): WordPressGateway {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);

  const cipher = new EnvelopeCipher({ masterKeyBase64: env.string("MASTER_ENCRYPTION_KEY") });
  const vault = new CredentialVault(cipher, new PgVaultStore(ownerDb));

  const websites = new WebsiteRepository(appDb);
  const wpConnections = new WordPressConnectionRepository(appDb);
  const pairing = new PairingRepository(appDb);
  const connectorAdmin = new ConnectorAdminRepository(ownerDb);
  const audits = new AuditRepository(appDb);
  const memberships = new MembershipRepository(appDb);

  const client = new WordPressConnectorClient({
    ssrf: { allowHttp: env.optional("WP_ALLOW_HTTP") === "true" },
  });

  const service = new WordPressService({
    websites,
    wpConnections,
    pairing,
    connectorAdmin,
    vault,
    client,
    authz: new AuthorizationService(),
  });

  // Register provider + tools on top of the existing (system) registry.
  const registry = baseRegistry;
  for (const def of createWordPressTools(service)) registry.registerTool(def);
  const origins = env.optional("BROWSER_ALLOWED_ORIGINS");
  const browser = new BrowserService({ runtime: new PlaywrightBrowserRuntime() });
  const browserOps = new WordPressBrowserOperations({
    wordpress: service,
    browser,
    ...(origins ? { globalOrigins: origins.split(",").map((origin) => origin.trim()).filter(Boolean) } : {}),
  });
  for (const def of createWordPressBrowserTools(browserOps)) registry.registerTool(def);
  const providers = new ProviderRegistry();
  providers.register(wordpressProvider);

  const executor = new ToolExecutor({
    registry,
    providers,
    authz: new AuthorizationService(),
    connections: new DbConnectionChecker(ownerDb),
    auditor: new DbAuditor(audits),
  });

  return {
    registry,
    providers,
    executor,
    service,
    resolvePrincipal: createDbPrincipalResolver(memberships),
    async close() {
      await browser.shutdown();
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
