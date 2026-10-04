import { env } from "@super-mcp/core";
import {
  Database,
  PgConnectionStore,
  PgPendingAuthorizationStore,
  PgVaultStore,
  loadDatabaseConfig,
} from "@super-mcp/database";
import { CredentialVault, EnvelopeCipher } from "@super-mcp/security";
import { ConnectionManager } from "@super-mcp/connections";
import type { ProviderRegistry, ToolRegistry } from "@super-mcp/registry";
import {
  MetaAdsService,
  MetaMarketingClient,
  MetaOAuthProvider,
  createMetaAdsTools,
  metaAdsProvider,
} from "@super-mcp/meta-ads";

/**
 * Composition root for the Meta Ads vertical (Phase 11). Mirrors the Google Ads
 * reference wiring for OAuth/API-native providers: ConnectionManager (OAuth 2.0 +
 * PKCE) + CredentialVault + MetaMarketingClient + MetaAdsService, with the tools +
 * provider registered onto the SHARED registry/providers so they execute through
 * the ONE shared ToolExecutor. No second execution pipeline, no connector.
 */
export interface MetaAdsVertical {
  readonly service: MetaAdsService;
  readonly connections: ConnectionManager;
  close(): Promise<void>;
}

/**
 * Meta Ads is wired only when a database + master key + provider-level Meta app
 * credentials (app id + secret) are configured. The app id/secret are PROVIDER
 * configuration (§50), never tenant credentials.
 */
export function isMetaAdsConfigured(): boolean {
  return Boolean(
    env.optional("DATABASE_URL") &&
      env.optional("MASTER_ENCRYPTION_KEY") &&
      env.optional("META_APP_ID") &&
      env.optional("META_APP_SECRET"),
  );
}

export interface BuildMetaAdsDeps {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
}

export function buildMetaAdsVertical(deps: BuildMetaAdsDeps): MetaAdsVertical {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);

  const cipher = new EnvelopeCipher({ masterKeyBase64: env.string("MASTER_ENCRYPTION_KEY") });
  const vault = new CredentialVault(cipher, new PgVaultStore(ownerDb));

  const client = new MetaMarketingClient({
    ...(env.optional("META_API_VERSION") ? { apiVersion: env.string("META_API_VERSION") } : {}),
  });

  const connections = new ConnectionManager({
    connections: new PgConnectionStore(ownerDb),
    pending: new PgPendingAuthorizationStore(ownerDb),
    vault,
    defaultRedirectUri: env.string(
      "META_OAUTH_REDIRECT_URI",
      `${env.string("PUBLIC_BASE_URL", "http://localhost:8787")}/connections/meta-ads/callback`,
    ),
  });
  connections.registerProvider(
    new MetaOAuthProvider({
      clientId: env.string("META_APP_ID"),
      clientSecret: env.string("META_APP_SECRET"),
      client,
    }),
  );

  const service = new MetaAdsService({ connections, client });

  // Register provider + tools onto the SHARED registry/providers so they run
  // through the shared executor (no private execution path).
  for (const def of createMetaAdsTools(service)) deps.registry.registerTool(def);
  deps.providers.register(metaAdsProvider);

  return {
    service,
    connections,
    async close() {
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
