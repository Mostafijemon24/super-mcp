import { z } from "zod";
import { ToolCategory, ToolRiskLevel, ToolStatus, type ToolDefinition } from "@super-mcp/registry";
import type { PlannerService } from "./service.js";

const planId = z.string().min(8).max(80);

export function createPlannerTools(service: PlannerService): ToolDefinition[] {
  const common = {
    category: ToolCategory.SYSTEM,
    providerId: "planner",
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    supportsRollback: false,
    supportsVerification: false,
    isIdempotent: true,
  } as const;
  return [
    {
      ...common,
      id: "planner.plan",
      name: "Create a plan",
      description: "Turn an objective into a validated execution plan. This does not execute any capability.",
      inputSchema: z.object({
        objective: z.string().min(1).max(500),
        constraints: z.record(z.unknown()).optional(),
      }).strict(),
      riskLevel: ToolRiskLevel.LOW,
      permissions: ["planner.plan"],
      requiresApproval: false,
      handler: async (input, ctx) => service.generatePlan(ctx.principal, { objective: String(input.objective), ...(input.constraints ? { constraints: input.constraints as Record<string, unknown> } : {}) }),
    },
    {
      ...common,
      id: "planner.explain",
      name: "Explain a plan",
      description: "Return a concise summary of a plan. This does not execute any capability.",
      inputSchema: z.object({ planId }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["planner.read"],
      requiresApproval: false,
      handler: async (input, ctx) => service.explain(ctx.principal, String(input.planId)),
    },
    {
      ...common,
      id: "planner.execute",
      name: "Execute a plan",
      description: "Execute an already validated plan through the tool executor after authorization, policy, and approval.",
      inputSchema: z.object({
        planId,
        approval: z.object({
          approved: z.boolean(),
          approvalId: z.string().min(1).max(80).optional(),
          organizationId: z.string().min(1).max(80),
          actorId: z.string().min(1).max(80),
          planId: z.string().min(8).max(80),
          planHash: z.string().length(64),
          stepIds: z.array(z.string()).max(20),
          capabilityIds: z.array(z.string()).max(20),
          targets: z.array(z.string()).max(20),
          risk: z.string().min(1).max(20),
          estimatedCost: z.string().min(1).max(40),
          policyVersion: z.string().min(1).max(40),
        }).strict().optional(),
      }).strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["planner.execute"],
      requiresApproval: false,
      handler: async (input, ctx) => service.execute(ctx.principal, String(input.planId), input.approval as never),
    },
    {
      ...common,
      id: "planner.status",
      name: "Read plan status",
      description: "Read the tenant-scoped state of a plan and its steps.",
      inputSchema: z.object({ planId }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["planner.read"],
      requiresApproval: false,
      handler: async (input, ctx) => service.status(ctx.principal, String(input.planId)),
    },
    {
      ...common,
      id: "planner.cancel",
      name: "Cancel a plan",
      description: "Stop steps that have not started. Completed mutations are not reversed.",
      inputSchema: z.object({ planId }).strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["planner.cancel"],
      requiresApproval: false,
      isIdempotent: true,
      handler: async (input, ctx) => service.cancel(ctx.principal, String(input.planId)),
    },
    {
      ...common,
      id: "planner.replan",
      name: "Replan after failure",
      description: "Create a new plan version after a failure. This does not bypass approval or policy.",
      inputSchema: z.object({ planId }).strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["planner.replan"],
      requiresApproval: false,
      isIdempotent: false,
      handler: async (input, ctx) => service.replan(ctx.principal, String(input.planId)),
    },
  ];
}

export const plannerProvider = {
  id: "planner",
  name: "Planner",
  version: "1.0.0",
  category: "SYSTEM",
  capabilities: ["planner"],
  documentation: "docs/PLANNER_ARCHITECTURE.md",
} as const;
