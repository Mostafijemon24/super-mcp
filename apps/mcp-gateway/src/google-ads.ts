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
  GoogleAdsClient,
  GoogleAdsOAuthProvider,
  GoogleAdsService,
  createGoogleAdsTools,
  googleAdsProvider,
} from "@super-mcp/google-ads";

/**
 * Composition root for the Google Ads vertical (Phase 9). This is the reference
 * wiring for OAuth/API-native providers: ConnectionManager (OAuth 2.1 + PKCE) +
 * CredentialVault + GoogleAdsClient + GoogleAdsService, with the tools + provider
 * registered onto the SHARED registry/providers so they execute through the ONE
 * shared ToolExecutor. There is NO connector and NO HMAC wire protocol.
 */
export interface GoogleAdsVertical {
  readonly service: GoogleAdsService;
  readonly connections: ConnectionManager;
  close(): Promise<void>;
}

/**
 * Google Ads is wired only when a database + master key + provider-level Google
 * credentials (developer token, OAuth client id) are configured. The developer
 * token is PROVIDER configuration (§6), never a tenant credential.
 */
export function isGoogleAdsConfigured(): boolean {
  return Boolean(
    env.optional("DATABASE_URL") &&
      env.optional("MASTER_ENCRYPTION_KEY") &&
      env.optional("GOOGLE_ADS_DEVELOPER_TOKEN") &&
      env.optional("GOOGLE_OAUTH_CLIENT_ID"),
  );
}

export interface BuildGoogleAdsDeps {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
}

export function buildGoogleAdsVertical(deps: BuildGoogleAdsDeps): GoogleAdsVertical {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);

  const cipher = new EnvelopeCipher({ masterKeyBase64: env.string("MASTER_ENCRYPTION_KEY") });
  const vault = new CredentialVault(cipher, new PgVaultStore(ownerDb));

  const client = new GoogleAdsClient({
    developerToken: env.string("GOOGLE_ADS_DEVELOPER_TOKEN"),
    ...(env.optional("GOOGLE_ADS_API_VERSION")
      ? { apiVersion: env.string("GOOGLE_ADS_API_VERSION") }
      : {}),
  });

  const connections = new ConnectionManager({
    connections: new PgConnectionStore(ownerDb),
    pending: new PgPendingAuthorizationStore(ownerDb),
    vault,
    defaultRedirectUri: env.string(
      "GOOGLE_OAUTH_REDIRECT_URI",
      `${env.string("PUBLIC_BASE_URL", "http://localhost:8787")}/connections/google-ads/callback`,
    ),
  });
  connections.registerProvider(
    new GoogleAdsOAuthProvider({
      clientId: env.string("GOOGLE_OAUTH_CLIENT_ID"),
      ...(env.optional("GOOGLE_OAUTH_CLIENT_SECRET")
        ? { clientSecret: env.string("GOOGLE_OAUTH_CLIENT_SECRET") }
        : {}),
      client,
    }),
  );

  const service = new GoogleAdsService({ connections, client });

  // Register provider + tools onto the SHARED registry/providers so they run
  // through the shared executor (no private execution path).
  for (const def of createGoogleAdsTools(service)) deps.registry.registerTool(def);
  deps.providers.register(googleAdsProvider);

  return {
    service,
    connections,
    async close() {
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
