import { ProviderStatus } from "@super-mcp/core";
import { Database } from "@super-mcp/database";
import type { ProviderRegistry, ToolRegistry } from "@super-mcp/registry";
import { FederationService, PgFederationStore, SdkFederationConnector, createFederationTools, federationProvider } from "@super-mcp/federation";

/**
 * Phase 19 composition. Management tools are available only when an operator
 * has configured a server URL and a database. Startup never dials that server.
 */
export function isExternalMcpConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.MCP_FEDERATION_SERVER_URL?.trim() && env.DATABASE_URL?.trim());
}

export function buildFederationVertical(deps: {
  registry: ToolRegistry;
  providers: ProviderRegistry;
}): { service: FederationService } {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl || !process.env.MCP_FEDERATION_SERVER_URL?.trim()) throw new Error("External MCP federation is not configured");
  const service = new FederationService({
    store: new PgFederationStore(new Database(databaseUrl)),
    connector: new SdkFederationConnector(),
  });
  deps.providers.register(federationProvider, ProviderStatus.HEALTHY);
  for (const tool of createFederationTools(service)) deps.registry.registerTool(tool);
  return { service };
}
