import type { ProviderRegistry, ToolRegistry } from "@super-mcp/registry";
import { ProviderStatus } from "@super-mcp/core";
import {
  BrowserService,
  PlaywrightBrowserRuntime,
  browserProvider,
  createBrowserTools,
  profileFromEnv,
} from "@super-mcp/browser";

/**
 * Phase 16 composition. The browser vertical is enabled only when the process
 * has a server-owned origin profile. Tool callers cannot supply that profile.
 */
export function isBrowserConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.BROWSER_ALLOWED_ORIGINS?.trim());
}

export function buildBrowserVertical(deps: {
  registry: ToolRegistry;
  providers: ProviderRegistry;
}): { service: BrowserService; close(): Promise<void> } {
  const profile = profileFromEnv(process.env);
  if (!profile) throw new Error("Browser profile is not configured");
  const service = new BrowserService({ runtime: new PlaywrightBrowserRuntime() });
  service.registerProfile(profile);
  deps.providers.register(browserProvider, ProviderStatus.HEALTHY);
  for (const tool of createBrowserTools(service)) deps.registry.registerTool(tool);
  return { service, close: () => service.shutdown() };
}
