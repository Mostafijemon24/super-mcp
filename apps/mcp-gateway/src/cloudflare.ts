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
  CloudflareApiClient,
  CloudflareService,
  CloudflareTokenProvider,
  cloudflareProvider,
  createCloudflareTools,
} from "@super-mcp/cloudflare";

/**
 * Cloudflare vertical (Phase 13). There is no platform-wide API token. Each
 * tenant token is supplied at connect time and stored in the CredentialVault.
 * The vertical can be mounted once the vault is configured; without a tenant
 * token, tools return CONNECTION_REQUIRED rather than fabricated inventory.
 */
export interface CloudflareVertical {
  readonly service: CloudflareService;
  readonly connections: ConnectionManager;
  close(): Promise<void>;
}

export function isCloudflareConfigured(): boolean {
  return Boolean(env.optional("DATABASE_URL") && env.optional("MASTER_ENCRYPTION_KEY"));
}

export function buildCloudflareVertical(deps: { registry: ToolRegistry; providers: ProviderRegistry }): CloudflareVertical {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);
  const cipher = new EnvelopeCipher({ masterKeyBase64: env.string("MASTER_ENCRYPTION_KEY") });
  const vault = new CredentialVault(cipher, new PgVaultStore(ownerDb));
  const client = new CloudflareApiClient();
  const connections = new ConnectionManager({
    connections: new PgConnectionStore(ownerDb),
    pending: new PgPendingAuthorizationStore(ownerDb),
    vault,
    defaultRedirectUri: env.string(
      "CLOUDFLARE_CONNECT_REDIRECT_URI",
      `${env.string("PUBLIC_BASE_URL", "http://localhost:8787")}/connections/cloudflare/callback`,
    ),
  });
  connections.registerProvider(new CloudflareTokenProvider(client));
  const service = new CloudflareService({ connections, client });
  for (const def of createCloudflareTools(service)) deps.registry.registerTool(def);
  deps.providers.register(cloudflareProvider);
  return {
    service,
    connections,
    async close() {
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
