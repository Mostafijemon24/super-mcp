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
  GitHubApiClient,
  GitHubAppProvider,
  GitHubService,
  createGitHubTools,
  githubProvider,
} from "@super-mcp/github";

/**
 * Composition root for the GitHub vertical (Phase 12). Mirrors the OAuth/API-native
 * verticals (Google Ads, Meta Ads): ConnectionManager + CredentialVault +
 * GitHubApiClient + GitHubService, with the tools + provider registered onto the
 * SHARED registry/providers so they execute through the ONE shared ToolExecutor. No
 * second execution pipeline, no connector. The GitHub App id/private key/slug are
 * PROVIDER configuration (§4), never tenant credentials.
 */
export interface GitHubVertical {
  readonly service: GitHubService;
  readonly connections: ConnectionManager;
  close(): Promise<void>;
}

export function isGitHubConfigured(): boolean {
  return Boolean(
    env.optional("DATABASE_URL") &&
      env.optional("MASTER_ENCRYPTION_KEY") &&
      env.optional("GITHUB_APP_ID") &&
      env.optional("GITHUB_APP_PRIVATE_KEY") &&
      env.optional("GITHUB_APP_SLUG"),
  );
}

export interface BuildGitHubDeps {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
}

export function buildGitHubVertical(deps: BuildGitHubDeps): GitHubVertical {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);

  const cipher = new EnvelopeCipher({ masterKeyBase64: env.string("MASTER_ENCRYPTION_KEY") });
  const vault = new CredentialVault(cipher, new PgVaultStore(ownerDb));

  const client = new GitHubApiClient({
    ...(env.optional("GITHUB_API_VERSION") ? { apiVersion: env.string("GITHUB_API_VERSION") } : {}),
  });

  const connections = new ConnectionManager({
    connections: new PgConnectionStore(ownerDb),
    pending: new PgPendingAuthorizationStore(ownerDb),
    vault,
    defaultRedirectUri: env.string(
      "GITHUB_OAUTH_REDIRECT_URI",
      `${env.string("PUBLIC_BASE_URL", "http://localhost:8787")}/connections/github/callback`,
    ),
  });
  // Private keys are often stored with escaped newlines in env; normalize them.
  const privateKeyPem = env.string("GITHUB_APP_PRIVATE_KEY").replace(/\\n/gu, "\n");
  connections.registerProvider(
    new GitHubAppProvider({
      appId: env.string("GITHUB_APP_ID"),
      privateKeyPem,
      appSlug: env.string("GITHUB_APP_SLUG"),
      client,
    }),
  );

  const service = new GitHubService({ connections, client });

  // Register provider + tools onto the SHARED registry/providers (one executor).
  for (const def of createGitHubTools(service)) deps.registry.registerTool(def);
  deps.providers.register(githubProvider);

  return {
    service,
    connections,
    async close() {
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
