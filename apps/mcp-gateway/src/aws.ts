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
import { AwsRoleProvider, AwsService, awsProvider, createAwsTools, createSdkAwsControlPlane } from "@super-mcp/aws";

/**
 * AWS vertical (Phase 13). Platform keys are deployment configuration for STS
 * AssumeRole — they are not customer access keys and are never written to
 * connection JSON. Tools register on the shared registry and executor.
 */
export interface AwsVertical {
  readonly service: AwsService;
  readonly connections: ConnectionManager;
  close(): Promise<void>;
}

export function isAwsConfigured(): boolean {
  return Boolean(
    env.optional("DATABASE_URL") &&
      env.optional("MASTER_ENCRYPTION_KEY") &&
      env.optional("AWS_PLATFORM_ACCESS_KEY_ID") &&
      env.optional("AWS_PLATFORM_SECRET_ACCESS_KEY"),
  );
}

export function buildAwsVertical(deps: { registry: ToolRegistry; providers: ProviderRegistry }): AwsVertical {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);
  const cipher = new EnvelopeCipher({ masterKeyBase64: env.string("MASTER_ENCRYPTION_KEY") });
  const vault = new CredentialVault(cipher, new PgVaultStore(ownerDb));
  const plane = createSdkAwsControlPlane({
    platformAccessKeyId: env.string("AWS_PLATFORM_ACCESS_KEY_ID"),
    platformSecretAccessKey: env.string("AWS_PLATFORM_SECRET_ACCESS_KEY"),
    ...(env.optional("AWS_PLATFORM_SESSION_TOKEN") ? { platformSessionToken: env.string("AWS_PLATFORM_SESSION_TOKEN") } : {}),
  });
  const connections = new ConnectionManager({
    connections: new PgConnectionStore(ownerDb),
    pending: new PgPendingAuthorizationStore(ownerDb),
    vault,
    defaultRedirectUri: env.string(
      "AWS_CONNECT_REDIRECT_URI",
      `${env.string("PUBLIC_BASE_URL", "http://localhost:8787")}/connections/aws/callback`,
    ),
  });
  connections.registerProvider(new AwsRoleProvider({ plane }));
  const service = new AwsService({ connections, plane });
  for (const def of createAwsTools(service)) deps.registry.registerTool(def);
  deps.providers.register(awsProvider);
  return {
    service,
    connections,
    async close() {
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
