import { z } from "zod";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ExecutionContext,
  type ToolDefinition,
  type ToolInput,
} from "@super-mcp/registry";
import { GA_SCOPES, GOOGLE_ADS_PROVIDER_ID } from "./scopes.js";
import { DATE_RANGE_PRESETS, REPORT_RESOURCES } from "./reporting.js";
import { toMicros } from "./budget.js";
import {
  CAMPAIGN_STATUSES,
  type CampaignStatus,
  type GoogleAdsSelector,
  type GoogleAdsService,
} from "./service.js";

const selectorShape = {
  connectionId: z.string().min(1).optional(),
  customerId: z.string().min(1).optional(),
};

function selectorFrom(input: ToolInput): GoogleAdsSelector {
  const connectionId = typeof input.connectionId === "string" ? input.connectionId : undefined;
  const customerId = typeof input.customerId === "string" ? input.customerId : undefined;
  return {
    ...(connectionId ? { connectionId } : {}),
    ...(customerId ? { customerId } : {}),
  };
}

/**
 * The Google Ads tool catalog (§14, §37). Every tool is code-backed and routes
 * exclusively through the ToolExecutor pipeline. Reads are low/no-risk; mutations
 * are isolated into HIGH-risk, approval-gated, independently-verified tools.
 */
export function createGoogleAdsTools(service: GoogleAdsService): ToolDefinition[] {
  const base = {
    category: ToolCategory.ADS,
    providerId: GOOGLE_ADS_PROVIDER_ID,
    requiresConnection: GOOGLE_ADS_PROVIDER_ID,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    timeoutMs: 30_000,
  } as const;

  const read = {
    ...base,
    riskLevel: ToolRiskLevel.READ,
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
  } as const;

  // ── Connection / accounts ────────────────────────────────────────────────
  const connectionTest: ToolDefinition = {
    ...read,
    id: "googleads.connection.test",
    name: "Test Google Ads connection",
    description: "Verify the Google Ads connection with a real authorized API call to the resolved customer.",
    inputSchema: z.object(selectorShape),
    permissions: ["googleads.account.read"],
    scopes: [GA_SCOPES.ACCOUNT_READ],
    handler: (input, ctx) => service.testConnection(ctx.principal, selectorFrom(input)),
  };

  const accountsList: ToolDefinition = {
    ...read,
    id: "googleads.accounts.list",
    name: "List Google Ads connections",
    description: "List this organization's Google Ads connections and their selected customer, if any.",
    inputSchema: z.object({}),
    permissions: ["googleads.account.read"],
    scopes: [GA_SCOPES.ACCOUNT_READ],
    handler: (_input, ctx) => service.listConnections(ctx.principal),
  };

  const accountsHierarchy: ToolDefinition = {
    ...read,
    id: "googleads.accounts.hierarchy",
    name: "Get Google Ads account hierarchy",
    description: "Return the accessible customer/MCC hierarchy for a connection (discovering it if needed).",
    inputSchema: z.object({ connectionId: z.string().min(1) }),
    permissions: ["googleads.account.read"],
    scopes: [GA_SCOPES.ACCOUNT_READ],
    handler: (input, ctx) => service.getHierarchy(ctx.principal, String(input.connectionId)),
  };

  const accountGet: ToolDefinition = {
    ...read,
    id: "googleads.account.get",
    name: "Get a Google Ads account",
    description: "Resolve and return the target customer account (deterministic; never silently chosen).",
    inputSchema: z.object(selectorShape),
    permissions: ["googleads.account.read"],
    scopes: [GA_SCOPES.ACCOUNT_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return { customer: target.customer, ...(target.loginCustomerId ? { loginCustomerId: target.loginCustomerId } : {}) };
    },
  };

  // ── Campaigns / ad groups / keywords / budgets ───────────────────────────
  const campaignsList: ToolDefinition = {
    ...read,
    id: "googleads.campaigns.list",
    name: "List campaigns",
    description: "List campaigns for the resolved Google Ads customer.",
    inputSchema: z.object(selectorShape),
    permissions: ["googleads.campaign.read"],
    scopes: [GA_SCOPES.CAMPAIGN_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listCampaigns(target);
    },
  };

  const campaignGet: ToolDefinition = {
    ...read,
    id: "googleads.campaign.get",
    name: "Get a campaign",
    description: "Return a single campaign by id for the resolved customer.",
    inputSchema: z.object({ ...selectorShape, campaignId: z.string().min(1) }),
    permissions: ["googleads.campaign.read"],
    scopes: [GA_SCOPES.CAMPAIGN_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getCampaign(target, String(input.campaignId));
    },
  };

  const adGroupsList: ToolDefinition = {
    ...read,
    id: "googleads.adgroups.list",
    name: "List ad groups",
    description: "List ad groups for the resolved Google Ads customer.",
    inputSchema: z.object(selectorShape),
    permissions: ["googleads.adgroup.read"],
    scopes: [GA_SCOPES.ADGROUP_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listAdGroups(target);
    },
  };

  const keywordsList: ToolDefinition = {
    ...read,
    id: "googleads.keywords.list",
    name: "List keywords",
    description: "List keywords for the resolved Google Ads customer.",
    inputSchema: z.object(selectorShape),
    permissions: ["googleads.keyword.read"],
    scopes: [GA_SCOPES.KEYWORD_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listKeywords(target);
    },
  };

  const budgetsList: ToolDefinition = {
    ...read,
    id: "googleads.budgets.list",
    name: "List budgets",
    description: "List campaign budgets for the resolved Google Ads customer.",
    inputSchema: z.object(selectorShape),
    permissions: ["googleads.budget.read"],
    scopes: [GA_SCOPES.BUDGET_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listBudgets(target);
    },
  };

  // ── Reporting (validated query model; no raw GAQL) ────────────────────────
  const reportingQuery: ToolDefinition = {
    ...read,
    id: "googleads.reporting.query",
    name: "Run a Google Ads report",
    description:
      "Run a validated metrics report (allowlisted resource/fields/date range). Raw GAQL is never accepted.",
    inputSchema: z.object({
      ...selectorShape,
      resource: z.enum(REPORT_RESOURCES),
      fields: z.array(z.string().min(1)).min(1).max(20),
      dateRange: z.enum(DATE_RANGE_PRESETS).optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      orderBy: z
        .object({ field: z.string().min(1), direction: z.enum(["ASC", "DESC"]).optional() })
        .optional(),
      limit: z.number().int().positive().max(10_000).optional(),
    }),
    permissions: ["googleads.reporting.read"],
    scopes: [GA_SCOPES.REPORTING_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.runReport(target, {
        resource: input.resource as (typeof REPORT_RESOURCES)[number],
        fields: input.fields as string[],
        dateRange: (input.dateRange as (typeof DATE_RANGE_PRESETS)[number]) ?? "LAST_30_DAYS",
        ...(typeof input.startDate === "string" ? { startDate: input.startDate } : {}),
        ...(typeof input.endDate === "string" ? { endDate: input.endDate } : {}),
        ...(input.orderBy && typeof input.orderBy === "object"
          ? {
              orderBy: {
                field: (input.orderBy as { field: string }).field,
                direction: ((input.orderBy as { direction?: "ASC" | "DESC" }).direction ?? "DESC"),
              },
            }
          : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      });
    },
  };

  // ── Planning (read-only) ─────────────────────────────────────────────────
  const campaignPlan: ToolDefinition = {
    ...base,
    id: "googleads.campaign.plan",
    name: "Plan a Google Ads change",
    description:
      "Read-only plan for a budget change: reads the current budget, computes the delta and risk. No changes made.",
    inputSchema: z.object({
      ...selectorShape,
      budgetId: z.string().min(1),
      newDailyBudget: z.number().positive(),
    }),
    riskLevel: ToolRiskLevel.LOW,
    permissions: ["googleads.campaign.plan"],
    scopes: [GA_SCOPES.BUDGET_READ],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.planBudgetUpdate(target, String(input.budgetId), toMicros(Number(input.newDailyBudget)));
    },
  };

  // ── Mutations (HIGH risk, approval-gated, independently verified) ──────────
  const campaignUpdate: ToolDefinition = {
    ...base,
    id: "googleads.campaign.update",
    name: "Update a campaign",
    description:
      "Update ONE campaign's status (ENABLED/PAUSED/REMOVED). High-risk, approval-gated, independently verified.",
    inputSchema: z.object({
      ...selectorShape,
      campaignId: z.string().min(1),
      status: z.enum(CAMPAIGN_STATUSES),
    }),
    riskLevel: ToolRiskLevel.HIGH,
    permissions: ["googleads.campaign.write"],
    scopes: [GA_SCOPES.CAMPAIGN_WRITE],
    requiresApproval: true,
    isIdempotent: false,
    supportsRollback: false,
    supportsVerification: true,
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updateCampaignStatus(target, String(input.campaignId), input.status as CampaignStatus);
    },
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const { verified } = await service.verifyCampaignStatus(
        target,
        String(input.campaignId),
        input.status as CampaignStatus,
      );
      return verified;
    },
  };

  const budgetUpdate: ToolDefinition = {
    ...base,
    id: "googleads.budget.update",
    name: "Update a campaign budget",
    description:
      "Update ONE campaign budget's daily amount. High-risk, approval-gated, guardrail-checked, independently verified.",
    inputSchema: z.object({
      ...selectorShape,
      budgetId: z.string().min(1),
      newDailyBudget: z.number().positive(),
      confirmLargeChange: z.boolean().optional(),
    }),
    riskLevel: ToolRiskLevel.HIGH,
    permissions: ["googleads.budget.write"],
    scopes: [GA_SCOPES.BUDGET_WRITE],
    requiresApproval: true,
    isIdempotent: false,
    supportsRollback: false,
    supportsVerification: true,
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updateBudget(target, String(input.budgetId), toMicros(Number(input.newDailyBudget)), {
        confirmLargeChange: input.confirmLargeChange === true,
      });
    },
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const { verified } = await service.verifyBudget(
        target,
        String(input.budgetId),
        toMicros(Number(input.newDailyBudget)),
      );
      return verified;
    },
  };

  // ── Standalone verification ──────────────────────────────────────────────
  const mutationVerify: ToolDefinition = {
    ...read,
    id: "googleads.mutation.verify",
    name: "Verify a Google Ads mutation",
    description: "Independently confirm a mutation's end-state by re-reading live state.",
    inputSchema: z.object({
      ...selectorShape,
      kind: z.enum(["campaign_status", "budget"]),
      campaignId: z.string().min(1).optional(),
      status: z.enum(CAMPAIGN_STATUSES).optional(),
      budgetId: z.string().min(1).optional(),
      newDailyBudget: z.number().positive().optional(),
    }),
    permissions: ["googleads.campaign.read"],
    scopes: [GA_SCOPES.CAMPAIGN_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      if (input.kind === "campaign_status") {
        if (!input.campaignId || !input.status) {
          return { verified: false, error: "campaignId and status required" };
        }
        return service.verifyCampaignStatus(target, String(input.campaignId), input.status as CampaignStatus);
      }
      if (!input.budgetId || typeof input.newDailyBudget !== "number") {
        return { verified: false, error: "budgetId and newDailyBudget required" };
      }
      return service.verifyBudget(target, String(input.budgetId), toMicros(Number(input.newDailyBudget)));
    },
  };

  return [
    connectionTest,
    accountsList,
    accountsHierarchy,
    accountGet,
    campaignsList,
    campaignGet,
    adGroupsList,
    keywordsList,
    budgetsList,
    reportingQuery,
    campaignPlan,
    campaignUpdate,
    budgetUpdate,
    mutationVerify,
  ];
}
