import { z } from "zod";
import { Errors } from "@super-mcp/core";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ExecutionContext,
  type ToolDefinition,
  type ToolInput,
} from "@super-mcp/registry";
import { META_ADS_PROVIDER_ID, META_SCOPES } from "./scopes.js";
import {
  BREAKDOWNS,
  DATE_PRESETS,
  INSIGHT_LEVELS,
  type InsightsQueryInput,
} from "./insights.js";
import { META_STATUSES, type MetaStatus } from "./types.js";
import type { MetaSelector, MetaAdsService } from "./service.js";

const selectorShape = {
  connectionId: z.string().min(1).optional(),
  adAccountId: z.string().min(1).optional(),
};

function selectorFrom(input: ToolInput): MetaSelector {
  const connectionId = typeof input.connectionId === "string" ? input.connectionId : undefined;
  const adAccountId = typeof input.adAccountId === "string" ? input.adAccountId : undefined;
  return {
    ...(connectionId ? { connectionId } : {}),
    ...(adAccountId ? { adAccountId } : {}),
  };
}

function budgetRefFrom(input: ToolInput): { campaignId?: string; adsetId?: string } {
  const campaignId = typeof input.campaignId === "string" ? input.campaignId : undefined;
  const adsetId = typeof input.adsetId === "string" ? input.adsetId : undefined;
  return { ...(campaignId ? { campaignId } : {}), ...(adsetId ? { adsetId } : {}) };
}

/**
 * The Meta Ads tool catalog (§12, §36, §37). Every tool is code-backed and routes
 * exclusively through the ToolExecutor pipeline (§38). Reads are low/no-risk;
 * mutations are isolated into HIGH-risk, approval-gated, independently-verified
 * tools. There is NO `metaads.graph.query` / `metaads.fetch` / raw-payload tool.
 */
export function createMetaAdsTools(service: MetaAdsService): ToolDefinition[] {
  const base = {
    category: ToolCategory.ADS,
    providerId: META_ADS_PROVIDER_ID,
    requiresConnection: META_ADS_PROVIDER_ID,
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

  const mutation = {
    ...base,
    riskLevel: ToolRiskLevel.HIGH,
    requiresApproval: true,
    isIdempotent: false,
    supportsRollback: false,
    supportsVerification: true,
  } as const;

  // ── Connection / discovery ─────────────────────────────────────────────────
  const connectionTest: ToolDefinition = {
    ...read,
    id: "metaads.connection.test",
    name: "Test Meta Ads connection",
    description: "Verify the Meta Ads connection with a real authorized API call to the resolved ad account.",
    inputSchema: z.object(selectorShape),
    permissions: ["metaads.account.read"],
    scopes: [META_SCOPES.ACCOUNT_READ],
    handler: (input, ctx) => service.testConnection(ctx.principal, selectorFrom(input)),
  };

  const businessesList: ToolDefinition = {
    ...read,
    id: "metaads.businesses.list",
    name: "List Meta businesses",
    description: "List the Business Portfolios accessible to a Meta Ads connection.",
    inputSchema: z.object({ connectionId: z.string().min(1) }),
    permissions: ["metaads.business.read"],
    scopes: [META_SCOPES.BUSINESS_READ],
    handler: (input, ctx) => service.listBusinesses(ctx.principal, String(input.connectionId)),
  };

  const accountsList: ToolDefinition = {
    ...read,
    id: "metaads.accounts.list",
    name: "List Meta ad accounts",
    description: "List the ad accounts accessible to a Meta Ads connection (deterministic; never auto-selected).",
    inputSchema: z.object({ connectionId: z.string().min(1) }),
    permissions: ["metaads.account.read"],
    scopes: [META_SCOPES.ACCOUNT_READ],
    handler: (input, ctx) => service.listAdAccounts(ctx.principal, String(input.connectionId)),
  };

  const accountGet: ToolDefinition = {
    ...read,
    id: "metaads.account.get",
    name: "Get a Meta ad account",
    description: "Resolve and return the target ad account (deterministic; REQUIRES_INPUT when ambiguous).",
    inputSchema: z.object(selectorShape),
    permissions: ["metaads.account.read"],
    scopes: [META_SCOPES.ACCOUNT_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getAdAccount(target);
    },
  };

  // ── Campaigns / ad sets / ads ──────────────────────────────────────────────
  const campaignsList: ToolDefinition = {
    ...read,
    id: "metaads.campaigns.list",
    name: "List campaigns",
    description: "List campaigns for the resolved Meta ad account.",
    inputSchema: z.object(selectorShape),
    permissions: ["metaads.campaign.read"],
    scopes: [META_SCOPES.CAMPAIGN_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listCampaigns(target);
    },
  };

  const campaignGet: ToolDefinition = {
    ...read,
    id: "metaads.campaign.get",
    name: "Get a campaign",
    description: "Return one campaign by id for the resolved ad account.",
    inputSchema: z.object({ ...selectorShape, campaignId: z.string().min(1) }),
    permissions: ["metaads.campaign.read"],
    scopes: [META_SCOPES.CAMPAIGN_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getCampaign(target, String(input.campaignId));
    },
  };

  const adsetsList: ToolDefinition = {
    ...read,
    id: "metaads.adsets.list",
    name: "List ad sets",
    description: "List ad sets for the resolved Meta ad account.",
    inputSchema: z.object(selectorShape),
    permissions: ["metaads.adset.read"],
    scopes: [META_SCOPES.ADSET_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listAdSets(target);
    },
  };

  const adsetGet: ToolDefinition = {
    ...read,
    id: "metaads.adset.get",
    name: "Get an ad set",
    description: "Return one ad set by id for the resolved ad account.",
    inputSchema: z.object({ ...selectorShape, adsetId: z.string().min(1) }),
    permissions: ["metaads.adset.read"],
    scopes: [META_SCOPES.ADSET_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getAdSet(target, String(input.adsetId));
    },
  };

  const adsList: ToolDefinition = {
    ...read,
    id: "metaads.ads.list",
    name: "List ads",
    description: "List ads for the resolved Meta ad account.",
    inputSchema: z.object(selectorShape),
    permissions: ["metaads.ad.read"],
    scopes: [META_SCOPES.AD_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.listAds(target);
    },
  };

  const adGet: ToolDefinition = {
    ...read,
    id: "metaads.ad.get",
    name: "Get an ad",
    description: "Return one ad by id for the resolved ad account.",
    inputSchema: z.object({ ...selectorShape, adId: z.string().min(1) }),
    permissions: ["metaads.ad.read"],
    scopes: [META_SCOPES.AD_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.getAd(target, String(input.adId));
    },
  };

  // ── Insights (validated query model; no raw Graph query) ───────────────────
  const insightsQuery: ToolDefinition = {
    ...read,
    id: "metaads.insights.query",
    name: "Query Meta insights",
    description:
      "Run a validated insights report (allowlisted level/metrics/breakdowns/date range). Raw Graph queries are never accepted.",
    inputSchema: z.object({
      ...selectorShape,
      objectId: z.string().min(1).optional(),
      level: z.enum(INSIGHT_LEVELS),
      metrics: z.array(z.string().min(1)).min(1).max(20),
      datePreset: z.enum(DATE_PRESETS).optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      breakdowns: z.array(z.enum(BREAKDOWNS)).max(4).optional(),
      limit: z.number().int().positive().max(1000).optional(),
    }),
    permissions: ["metaads.insights.read"],
    scopes: [META_SCOPES.INSIGHTS_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const query: InsightsQueryInput = {
        level: input.level as InsightsQueryInput["level"],
        metrics: input.metrics as string[],
        datePreset: (input.datePreset as InsightsQueryInput["datePreset"]) ?? "LAST_30_DAYS",
        ...(typeof input.startDate === "string" ? { startDate: input.startDate } : {}),
        ...(typeof input.endDate === "string" ? { endDate: input.endDate } : {}),
        ...(Array.isArray(input.breakdowns) ? { breakdowns: input.breakdowns as InsightsQueryInput["breakdowns"] } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      };
      const objectId = typeof input.objectId === "string" ? input.objectId : undefined;
      return service.queryInsights(target, objectId, query);
    },
  };

  // ── Planning (read-only) ───────────────────────────────────────────────────
  const campaignPlan: ToolDefinition = {
    ...base,
    id: "metaads.campaign.plan",
    name: "Plan a Meta campaign",
    description:
      "Produce a read-only campaign plan. Creates nothing; unknown required inputs are reported, never invented.",
    inputSchema: z.object({
      ...selectorShape,
      objective: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
      dailyBudget: z.number().positive().optional(),
      notes: z.string().optional(),
    }),
    riskLevel: ToolRiskLevel.LOW,
    permissions: ["metaads.campaign.plan"],
    scopes: [META_SCOPES.CAMPAIGN_READ],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.planCampaign(target, {
        ...(typeof input.objective === "string" ? { objective: input.objective } : {}),
        ...(typeof input.name === "string" ? { name: input.name } : {}),
        ...(typeof input.dailyBudget === "number" ? { dailyBudget: input.dailyBudget } : {}),
        ...(typeof input.notes === "string" ? { notes: input.notes } : {}),
      });
    },
  };

  // ── Mutations (HIGH risk, approval-gated, independently verified) ───────────
  const campaignUpdate: ToolDefinition = {
    ...mutation,
    id: "metaads.campaign.update",
    name: "Update a campaign",
    description:
      "Update ONE campaign's status (ACTIVE/PAUSED). High-risk, approval-gated, independently verified.",
    inputSchema: z.object({ ...selectorShape, campaignId: z.string().min(1), status: z.enum(META_STATUSES) }),
    permissions: ["metaads.campaign.write"],
    scopes: [META_SCOPES.CAMPAIGN_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updateCampaignStatus(target, String(input.campaignId), input.status as MetaStatus);
    },
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const { verified } = await service.verifyCampaignStatus(
        target,
        String(input.campaignId),
        input.status as MetaStatus,
      );
      return verified;
    },
  };

  const adsetUpdate: ToolDefinition = {
    ...mutation,
    id: "metaads.adset.update",
    name: "Update an ad set",
    description:
      "Update ONE ad set's status (ACTIVE/PAUSED). High-risk, approval-gated, independently verified.",
    inputSchema: z.object({ ...selectorShape, adsetId: z.string().min(1), status: z.enum(META_STATUSES) }),
    permissions: ["metaads.adset.write"],
    scopes: [META_SCOPES.ADSET_WRITE],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updateAdSetStatus(target, String(input.adsetId), input.status as MetaStatus);
    },
    verify: async (input: ToolInput, _output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const { verified } = await service.verifyAdSetStatus(
        target,
        String(input.adsetId),
        input.status as MetaStatus,
      );
      return verified;
    },
  };

  const budgetUpdate: ToolDefinition = {
    ...mutation,
    id: "metaads.budget.update",
    name: "Update a daily budget",
    description:
      "Update ONE daily budget (campaign CBO or ad set). Resolves budget ownership, guardrail-checked, approval-gated, independently verified.",
    inputSchema: z.object({
      ...selectorShape,
      campaignId: z.string().min(1).optional(),
      adsetId: z.string().min(1).optional(),
      newDailyBudget: z.number().positive(),
      confirmLargeChange: z.boolean().optional(),
    }),
    permissions: ["metaads.budget.write"],
    scopes: [META_SCOPES.BUDGET_WRITE],
    handler: async (input, ctx) => {
      // Exactly one of campaignId / adsetId must be supplied (§19 strict fidelity).
      if (Boolean(input.campaignId) === Boolean(input.adsetId)) {
        throw Errors.validation("Specify exactly one of campaignId or adsetId");
      }
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      return service.updateBudget(target, budgetRefFrom(input), Number(input.newDailyBudget), {
        confirmLargeChange: input.confirmLargeChange === true,
      });
    },
    verify: async (input: ToolInput, output: unknown, ctx: ExecutionContext) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      const requestedMinor = (output as { requested?: { dailyMinor?: number } })?.requested?.dailyMinor;
      if (typeof requestedMinor !== "number") return false;
      const { verified } = await service.verifyBudget(target, budgetRefFrom(input), requestedMinor);
      return verified;
    },
  };

  // ── Standalone verification ────────────────────────────────────────────────
  const mutationVerify: ToolDefinition = {
    ...read,
    id: "metaads.mutation.verify",
    name: "Verify a Meta mutation",
    description: "Independently confirm a mutation's end-state by re-reading live state.",
    inputSchema: z.object({
      ...selectorShape,
      kind: z.enum(["campaign_status", "adset_status", "budget"]),
      campaignId: z.string().min(1).optional(),
      adsetId: z.string().min(1).optional(),
      status: z.enum(META_STATUSES).optional(),
      expectedDailyMinor: z.number().int().nonnegative().optional(),
    }),
    permissions: ["metaads.campaign.read"],
    scopes: [META_SCOPES.CAMPAIGN_READ],
    handler: async (input, ctx) => {
      const target = await service.resolveTarget(ctx.principal, selectorFrom(input));
      if (input.kind === "campaign_status") {
        if (!input.campaignId || !input.status) return { verified: false, error: "campaignId and status required" };
        return service.verifyCampaignStatus(target, String(input.campaignId), input.status as MetaStatus);
      }
      if (input.kind === "adset_status") {
        if (!input.adsetId || !input.status) return { verified: false, error: "adsetId and status required" };
        return service.verifyAdSetStatus(target, String(input.adsetId), input.status as MetaStatus);
      }
      if (typeof input.expectedDailyMinor !== "number") {
        return { verified: false, error: "expectedDailyMinor required" };
      }
      return service.verifyBudget(target, budgetRefFrom(input), Number(input.expectedDailyMinor));
    },
  };

  return [
    connectionTest,
    businessesList,
    accountsList,
    accountGet,
    campaignsList,
    campaignGet,
    adsetsList,
    adsetGet,
    adsList,
    adGet,
    insightsQuery,
    campaignPlan,
    campaignUpdate,
    adsetUpdate,
    budgetUpdate,
    mutationVerify,
  ];
}
