import { env, ProviderStatus } from "@super-mcp/core";
import {
  Database,
  PgConnectionStore,
  PgPendingAuthorizationStore,
  PgVaultStore,
  WebsiteRepository,
  loadDatabaseConfig,
} from "@super-mcp/database";
import { CredentialVault, EnvelopeCipher } from "@super-mcp/security";
import { ConnectionManager } from "@super-mcp/connections";
import type { Principal } from "@super-mcp/authorization";
import type { ProviderDefinition, ProviderRegistry, ToolRegistry } from "@super-mcp/registry";
import {
  PageSpeedClient,
  SearchConsoleClient,
  SearchConsoleOAuthProvider,
  SeoService,
  WebsiteSEOProvider,
  createSeoTools,
  pageSpeedProvider,
  searchConsoleProvider,
  SEO_WEBSITE_PROVIDER_ID,
  type SeoWebsiteRef,
  type WebsiteResolver,
} from "@super-mcp/seo";

/**
 * Composition root for the SEO vertical (Phase 10). SEO is a COMPOSITE domain:
 * the website provider (public fetch) is always available when a DB is present,
 * while Search Console (OAuth) and PageSpeed (API key) are enabled only when their
 * provider-level configuration exists. Everything registers onto the SHARED
 * registry/providers so SEO tools run through the ONE shared ToolExecutor — no
 * private execution path (§36, §63).
 */
export interface SeoVertical {
  readonly service: SeoService;
  readonly connections?: ConnectionManager;
  close(): Promise<void>;
}

/** SEO needs at least a database (for the org-owned websites + domain binding). */
export function isSeoConfigured(): boolean {
  return Boolean(env.optional("DATABASE_URL"));
}

/** Search Console additionally needs OAuth client + master key (for the vault). */
export function isSearchConsoleConfigured(): boolean {
  return Boolean(env.optional("GOOGLE_OAUTH_CLIENT_ID") && env.optional("MASTER_ENCRYPTION_KEY"));
}

/** PageSpeed needs a provider-level API key. */
export function isPageSpeedConfigured(): boolean {
  return Boolean(env.optional("PAGESPEED_API_KEY"));
}

const seoWebsiteProvider: ProviderDefinition = {
  id: SEO_WEBSITE_PROVIDER_ID,
  name: "Website SEO",
  version: "1.0.0",
  category: "SEO",
  capabilities: ["seo.website.read", "seo.audit.read", "seo.page.read"],
  documentation: "docs/SEO.md",
};

/** DB-backed, tenant-scoped website resolver (RLS enforces cross-tenant isolation). */
class DbWebsiteResolver implements WebsiteResolver {
  constructor(private readonly websites: WebsiteRepository) {}
  async get(principal: Principal, websiteId: string): Promise<SeoWebsiteRef | undefined> {
    const row = await this.websites.get(
      { userId: principal.userId, organizationId: principal.organizationId },
      websiteId,
    );
    return row ? { id: row.id, url: row.url, organizationId: row.organization_id } : undefined;
  }
  async list(principal: Principal): Promise<SeoWebsiteRef[]> {
    const rows = await this.websites.list({ userId: principal.userId, organizationId: principal.organizationId });
    return rows.map((r) => ({ id: r.id, url: r.url, organizationId: r.organization_id }));
  }
}

export interface BuildSeoDeps {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
}

export function buildSeoVertical(deps: BuildSeoDeps): SeoVertical {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);

  const websites = new DbWebsiteResolver(new WebsiteRepository(appDb));
  const website = new WebsiteSEOProvider();

  // Optional: Search Console (OAuth) — reuses the OAuth ConnectionManager subsystem.
  let connections: ConnectionManager | undefined;
  let searchConsole: SearchConsoleClient | undefined;
  if (isSearchConsoleConfigured()) {
    const vault = new CredentialVault(
      new EnvelopeCipher({ masterKeyBase64: env.string("MASTER_ENCRYPTION_KEY") }),
      new PgVaultStore(ownerDb),
    );
    searchConsole = new SearchConsoleClient();
    connections = new ConnectionManager({
      connections: new PgConnectionStore(ownerDb),
      pending: new PgPendingAuthorizationStore(ownerDb),
      vault,
      defaultRedirectUri: env.string(
        "SEARCH_CONSOLE_REDIRECT_URI",
        `${env.string("PUBLIC_BASE_URL", "http://localhost:8787")}/connections/google-search-console/callback`,
      ),
    });
    connections.registerProvider(
      new SearchConsoleOAuthProvider({
        clientId: env.string("GOOGLE_OAUTH_CLIENT_ID"),
        ...(env.optional("GOOGLE_OAUTH_CLIENT_SECRET")
          ? { clientSecret: env.string("GOOGLE_OAUTH_CLIENT_SECRET") }
          : {}),
        client: searchConsole,
      }),
    );
  }

  // Optional: PageSpeed (API key provider config).
  let pageSpeed: PageSpeedClient | undefined;
  if (isPageSpeedConfigured()) {
    pageSpeed = new PageSpeedClient({ apiKey: env.string("PAGESPEED_API_KEY") });
  }

  const service = new SeoService({
    websites,
    website,
    ...(connections ? { connections } : {}),
    ...(searchConsole ? { searchConsole } : {}),
    ...(pageSpeed ? { pageSpeed } : {}),
  });

  // Register tools + providers onto the SHARED registry/providers.
  for (const def of createSeoTools(service)) deps.registry.registerTool(def);
  deps.providers.register(seoWebsiteProvider, ProviderStatus.HEALTHY);
  if (searchConsole) deps.providers.register(searchConsoleProvider, ProviderStatus.HEALTHY);
  if (pageSpeed) deps.providers.register(pageSpeedProvider, ProviderStatus.HEALTHY);
  // When PageSpeed is not configured the provider is simply absent → the
  // performance tool returns PROVIDER_UNAVAILABLE rather than faking metrics.

  return {
    service,
    ...(connections ? { connections } : {}),
    async close() {
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
