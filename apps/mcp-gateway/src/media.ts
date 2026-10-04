import { ProviderStatus } from "@super-mcp/core";
import { Database } from "@super-mcp/database";
import type { ProviderRegistry, ToolRegistry } from "@super-mcp/registry";
import { MediaService, OpenAiImageProvider, PgMediaStore, createMediaTools, mediaProvider } from "@super-mcp/media";

/**
 * Phase 18 composition. The media vertical is enabled only when a server-side
 * provider credential exists. Startup does not generate an image.
 */
export function isMediaConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.OPENAI_API_KEY?.trim() && env.DATABASE_URL?.trim());
}

export function buildMediaVertical(deps: {
  registry: ToolRegistry;
  providers: ProviderRegistry;
}): { service: MediaService } {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!apiKey || !databaseUrl) throw new Error("Media provider is not configured");
  const service = new MediaService({
    store: new PgMediaStore(new Database(databaseUrl)),
    providers: [new OpenAiImageProvider(apiKey)],
  });
  deps.providers.register(mediaProvider, ProviderStatus.HEALTHY);
  for (const tool of createMediaTools(service)) deps.registry.registerTool(tool);
  return { service };
}
