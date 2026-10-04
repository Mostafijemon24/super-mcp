import { z } from "zod";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ToolDefinition,
} from "@super-mcp/registry";
import { WP_SCOPES, WORDPRESS_PROVIDER_ID } from "../scopes.js";
import type { WordPressBrowserOperations, WordPressOperationApproval } from "./service.js";

const connectionId = z.string().uuid();
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/u);

/**
 * Optional fields exist so a caller-supplied admin URL or script is rejected
 * as blocked, rather than disappearing in schema stripping.
 */
const callerShape = {
  connectionId,
  adminUrl: z.string().optional(),
  siteUrl: z.string().optional(),
  url: z.string().optional(),
  script: z.string().optional(),
  selector: z.string().optional(),
  css: z.string().optional(),
  javascript: z.string().optional(),
  sessionId: z.string().optional(),
  action: z.string().optional(),
};

function inputOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function approvalOf(approval: { approved: boolean; approvedBy?: string } | undefined): WordPressOperationApproval | undefined {
  return approval as WordPressOperationApproval | undefined;
}

/**
 * Typed WordPress browser tools. There is no generic admin action. Each tool
 * still enters through the ToolExecutor (authorize, policy, approval, audit).
 */
export function createWordPressBrowserTools(service: WordPressBrowserOperations): ToolDefinition[] {
  const base = {
    category: ToolCategory.WORDPRESS,
    providerId: WORDPRESS_PROVIDER_ID,
    requiresConnection: WORDPRESS_PROVIDER_ID,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    timeoutMs: 45_000,
  } as const;

  const read = (tool: Omit<ToolDefinition, "category" | "providerId" | "requiresConnection" | "status" | "version" | "timeoutMs" | "riskLevel" | "permissions" | "requiresApproval" | "isIdempotent" | "supportsRollback" | "supportsVerification"> & { scopes?: ToolDefinition["scopes"] }): ToolDefinition => ({
    ...base,
    riskLevel: ToolRiskLevel.READ,
    permissions: ["wordpress.browser.read"],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    ...tool,
  });

  return [
    read({
      id: "wordpress.browser.connection.test",
      name: "Test WordPress admin access",
      description: "Use the WordPress API when the connector advertises it. Otherwise open the bound admin origin.",
      inputSchema: z.object(callerShape).strict(),
      scopes: [WP_SCOPES.SITE_READ],
      handler: (input, ctx) => service.connectionTest(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.dashboard.read",
      name: "Read WordPress dashboard",
      description: "Read bounded dashboard notices from the connection's WordPress admin origin.",
      inputSchema: z.object(callerShape).strict(),
      handler: (input, ctx) => service.dashboard(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.plugins.list",
      name: "List WordPress plugins",
      description: "List plugin slug, version, activation, and update availability from the bound admin origin.",
      inputSchema: z.object(callerShape).strict(),
      handler: (input, ctx) => service.pluginsList(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.plugins.inspect",
      name: "Inspect a WordPress plugin",
      description: "Resolve one plugin by slug. Ambiguous matches stop instead of guessing.",
      inputSchema: z.object({ ...callerShape, plugin: slug }).strict(),
      handler: (input, ctx) => service.pluginsInspect(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.themes.list",
      name: "List WordPress themes",
      description: "List theme slug, version, activation, and update availability from the bound admin origin.",
      inputSchema: z.object(callerShape).strict(),
      handler: (input, ctx) => service.themesList(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.themes.inspect",
      name: "Inspect a WordPress theme",
      description: "Resolve one theme by slug. Ambiguous matches stop instead of guessing.",
      inputSchema: z.object({ ...callerShape, theme: slug }).strict(),
      handler: (input, ctx) => service.themesInspect(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.settings.read",
      name: "Read allowlisted WordPress settings",
      description: "Read an allowlisted set of site settings. Secrets, keys, and salts are never returned.",
      inputSchema: z.object(callerShape).strict(),
      handler: (input, ctx) => service.settingsRead(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.site.health.read",
      name: "Read WordPress site health",
      description: "Prefer the WordPress health API. Browser fallback returns a bounded health summary.",
      inputSchema: z.object(callerShape).strict(),
      scopes: [WP_SCOPES.HEALTH_READ],
      handler: (input, ctx) => service.healthRead(ctx.principal, inputOf(input)),
    }),
    read({
      id: "wordpress.browser.operation.verify",
      name: "Verify a WordPress operation",
      description: "Re-read a completed WordPress operation. API verification is preferred and the mutation is not repeated.",
      inputSchema: z.object({ ...callerShape, operationId: z.string().min(4).max(80) }).strict(),
      handler: (input, ctx) => service.verify(ctx.principal, inputOf(input)),
    }),
    {
      ...base,
      id: "wordpress.browser.plugins.update",
      name: "Update one WordPress plugin",
      description: "Update one plugin by slug after approval. The API is preferred when a plugin update capability exists; this fallback never installs, deletes, or edits PHP.",
      inputSchema: z.object({ ...callerShape, plugin: slug }).strict(),
      riskLevel: ToolRiskLevel.HIGH,
      permissions: ["wordpress.browser.mutate", "wordpress.browser.plugin.update"],
      requiresApproval: true,
      isIdempotent: true,
      supportsRollback: false,
      supportsVerification: false,
      handler: (input, ctx) => service.pluginsUpdate(ctx.principal, inputOf(input), approvalOf(ctx.approval)),
    },
    {
      ...base,
      id: "wordpress.browser.themes.update",
      name: "Update one WordPress theme",
      description: "Update one theme by slug after approval. The update does not activate, customize, install, or delete a theme.",
      inputSchema: z.object({ ...callerShape, theme: slug }).strict(),
      riskLevel: ToolRiskLevel.HIGH,
      permissions: ["wordpress.browser.mutate", "wordpress.browser.theme.update"],
      requiresApproval: true,
      isIdempotent: true,
      supportsRollback: false,
      supportsVerification: false,
      handler: (input, ctx) => service.themesUpdate(ctx.principal, inputOf(input), approvalOf(ctx.approval)),
    },
  ];
}
