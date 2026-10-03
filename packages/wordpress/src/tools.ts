import { z } from "zod";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ExecutionContext,
  type ToolDefinition,
  type ToolInput,
} from "@super-mcp/registry";
import { Errors } from "@super-mcp/core";
import { summarizeHealth } from "./diagnosis.js";
import { REPAIR_ACTIONS } from "./operations.js";
import { WP_SCOPES, WORDPRESS_PROVIDER_ID } from "./scopes.js";
import type { ConnectionSelector, WordPressService } from "./service.js";

const selectorShape = {
  connectionId: z.string().uuid().optional(),
  websiteId: z.string().uuid().optional(),
};

function selectorFrom(input: ToolInput): ConnectionSelector {
  const connectionId = typeof input.connectionId === "string" ? input.connectionId : undefined;
  const websiteId = typeof input.websiteId === "string" ? input.websiteId : undefined;
  return {
    ...(connectionId ? { connectionId } : {}),
    ...(websiteId ? { websiteId } : {}),
  };
}

/**
 * The seven WordPress tools (§8). All are code-backed and route through the
 * ToolExecutor pipeline; none can be invoked out-of-band. Mutations are isolated
 * to a single HIGH-risk, approval-gated, independently-verified tool.
 */
export function createWordPressTools(service: WordPressService): ToolDefinition[] {
  const base = {
    category: ToolCategory.WORDPRESS,
    providerId: WORDPRESS_PROVIDER_ID,
    requiresConnection: WORDPRESS_PROVIDER_ID,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    timeoutMs: 30_000,
  } as const;

  const connectionTest: ToolDefinition = {
    ...base,
    id: "wordpress.connection.test",
    name: "Test WordPress connection",
    description: "Verify a paired WordPress site responds to a signed, authenticated round-trip.",
    inputSchema: z.object(selectorShape),
    riskLevel: ToolRiskLevel.READ,
    permissions: ["wordpress.read"],
    scopes: [WP_SCOPES.SITE_READ],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: (input, ctx) => service.testConnection(ctx.principal, selectorFrom(input)),
  };

  const siteGet: ToolDefinition = {
    ...base,
    id: "wordpress.site.get",
    name: "Get WordPress site info",
    description: "Return core site metadata (WP/PHP versions, active theme/plugins) from the live site.",
    inputSchema: z.object(selectorShape),
    riskLevel: ToolRiskLevel.READ,
    permissions: ["wordpress.read"],
    scopes: [WP_SCOPES.SITE_READ],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: async (input, ctx) => {
      const resolved = await service.resolveConnection(ctx.principal, selectorFrom(input));
      return service.getSiteInfo(resolved);
    },
  };

  const healthCheck: ToolDefinition = {
    ...base,
    id: "wordpress.health.check",
    name: "Check WordPress health",
    description: "Run the connector's health probes and return a structured, evidence-bearing report.",
    inputSchema: z.object(selectorShape),
    riskLevel: ToolRiskLevel.READ,
    permissions: ["wordpress.read"],
    scopes: [WP_SCOPES.HEALTH_READ],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: async (input, ctx) => {
      const resolved = await service.resolveConnection(ctx.principal, selectorFrom(input));
      const health = await service.getHealth(resolved);
      return { health, summary: summarizeHealth(health) };
    },
  };

  const diagnose: ToolDefinition = {
    ...base,
    id: "wordpress.diagnose",
    name: "Diagnose WordPress issues",
    description: "Derive evidence-based findings from live health/site data. Read-only; no changes made.",
    inputSchema: z.object(selectorShape),
    riskLevel: ToolRiskLevel.LOW,
    permissions: ["wordpress.diagnose"],
    scopes: [WP_SCOPES.DIAGNOSE],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: (input, ctx) => service.diagnose(ctx.principal, selectorFrom(input)),
  };

  const repairPlan: ToolDefinition = {
    ...base,
    id: "wordpress.repair.plan",
    name: "Plan WordPress repairs",
    description: "Produce an ordered, approval-gated repair plan from current findings. Read-only; no changes made.",
    inputSchema: z.object(selectorShape),
    riskLevel: ToolRiskLevel.LOW,
    permissions: ["wordpress.diagnose"],
    scopes: [WP_SCOPES.DIAGNOSE],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: (input, ctx) => service.planRepairs(ctx.principal, selectorFrom(input)),
  };

  const repairApply: ToolDefinition = {
    ...base,
    id: "wordpress.repair.apply",
    name: "Apply a WordPress repair",
    description:
      "Apply ONE allowlisted repair action to the live site. High-risk, approval-gated, and independently verified.",
    inputSchema: z.object({
      ...selectorShape,
      action: z.enum(REPAIR_ACTIONS),
      params: z.record(z.unknown()).optional(),
      // The health check this repair is expected to resolve — used for verification.
      checkId: z.string().min(1),
    }),
    riskLevel: ToolRiskLevel.HIGH,
    permissions: ["wordpress.repair"],
    scopes: [WP_SCOPES.REPAIR],
    requiresApproval: true,
    isIdempotent: false,
    supportsRollback: false,
    supportsVerification: true,
    handler: async (input, ctx) => {
      const resolved = await service.resolveConnection(ctx.principal, selectorFrom(input));
      const result = await service.applyRepair(resolved, {
        action: String(input.action),
        ...(input.params && typeof input.params === "object"
          ? { params: input.params as Record<string, unknown> }
          : {}),
      });
      return { ...result, checkId: input.checkId };
    },
    // INDEPENDENT verification: re-read live health AFTER the mutation and confirm
    // the targeted check now passes. Never trusts the repair response.
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const checkId = typeof input.checkId === "string" ? input.checkId : undefined;
      if (!checkId) return false;
      const resolved = await service.resolveConnection(ctx.principal, selectorFrom(input));
      const { verified } = await service.verifyRepair(resolved, checkId);
      return verified;
    },
  };

  const repairVerify: ToolDefinition = {
    ...base,
    id: "wordpress.repair.verify",
    name: "Verify a WordPress repair",
    description: "Independently confirm a repair's end-state by re-reading live health. Read-only.",
    inputSchema: z.object({
      ...selectorShape,
      checkId: z.string().min(1),
    }),
    riskLevel: ToolRiskLevel.READ,
    permissions: ["wordpress.diagnose"],
    scopes: [WP_SCOPES.HEALTH_READ],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: async (input, ctx) => {
      const checkId = typeof input.checkId === "string" ? input.checkId : undefined;
      if (!checkId) throw Errors.validation("checkId is required");
      const resolved = await service.resolveConnection(ctx.principal, selectorFrom(input));
      const { verified, health } = await service.verifyRepair(resolved, checkId);
      return { verified, checkId, health };
    },
  };

  return [connectionTest, siteGet, healthCheck, diagnose, repairPlan, repairApply, repairVerify];
}
