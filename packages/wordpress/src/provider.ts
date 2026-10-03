import type { ProviderDefinition } from "@super-mcp/registry";
import { WORDPRESS_PROVIDER_ID } from "./scopes.js";

/**
 * WordPress provider definition (§52). This is the reference provider for the
 * platform: every future provider (Ads, SEO, GitHub, Cloud, …) follows the same
 * Provider → Connection → Registry → Executor → Policy → Verify → Audit shape.
 */
export const wordpressProvider: ProviderDefinition = {
  id: WORDPRESS_PROVIDER_ID,
  name: "WordPress",
  version: "1.0.0",
  category: "WORDPRESS",
  capabilities: ["website.read", "website.health", "website.diagnose", "website.repair"],
  requiredCredentials: ["connector-hmac-secret"],
  documentation: "docs/WORDPRESS_CONNECTOR.md",
};
