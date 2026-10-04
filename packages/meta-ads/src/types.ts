/**
 * Normalized Meta Ads DTOs (§54).
 *
 * Super MCP NEVER exposes raw Graph API payloads as its contract. These are the
 * stable internal shapes; the client/service map Meta's fields onto them and keep
 * the hierarchy (Business → Ad Account → Campaign → Ad Set → Ad) explicit (§14).
 */

/** A Business Portfolio / Business Manager (§9). */
export interface MetaBusiness {
  readonly id: string;
  readonly name: string;
  readonly connectionId: string;
  readonly verificationStatus?: string;
}

/** An ad account (§10). `id` is the bare numeric id; `actId` is the `act_…` form. */
export interface MetaAdAccount {
  readonly id: string;
  readonly actId: string;
  readonly name: string;
  readonly currency: string;
  readonly timezoneName?: string;
  /** Meta numeric account_status (1 = ACTIVE, 2 = DISABLED, …). */
  readonly accountStatus?: number;
  readonly businessId?: string;
  readonly connectionId: string;
}

export type BudgetLevel = "CAMPAIGN" | "ADSET" | "NONE";

/** Where a budget actually lives for a campaign/ad set (§22). */
export interface MetaBudget {
  readonly level: BudgetLevel;
  /** The campaign or ad set id that owns the budget. */
  readonly ownerId: string;
  readonly ownerType: "campaign" | "adset";
  readonly currency: string;
  /** Daily budget in integer minor units, if set. */
  readonly dailyMinor?: number;
  /** Lifetime budget in integer minor units, if set. */
  readonly lifetimeMinor?: number;
}

export interface MetaCampaign {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly effectiveStatus?: string;
  readonly objective?: string;
  readonly dailyBudgetMinor?: number;
  readonly lifetimeBudgetMinor?: number;
  /** True when the campaign holds the budget (CBO) rather than its ad sets. */
  readonly usesCampaignBudget: boolean;
}

export interface MetaAdSet {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly effectiveStatus?: string;
  readonly campaignId?: string;
  readonly optimizationGoal?: string;
  readonly billingEvent?: string;
  readonly dailyBudgetMinor?: number;
  readonly lifetimeBudgetMinor?: number;
}

export interface MetaAd {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly effectiveStatus?: string;
  readonly adsetId?: string;
  readonly campaignId?: string;
  readonly creativeId?: string;
}

/** A single normalized insights row. Dimension keys vary with level/breakdowns. */
export interface MetaInsightRow {
  readonly [key: string]: string | number | undefined;
}

/** Context attached to an insights result so ambiguous metrics are not flattened (§16). */
export interface MetaInsightContext {
  readonly level: string;
  readonly datePreset?: string;
  readonly since?: string;
  readonly until?: string;
  readonly breakdowns?: readonly string[];
  readonly accountId: string;
  readonly currency: string;
  readonly note: string;
}

/** The outcome of a verified mutation (§28, §30). */
export interface MetaMutationResult {
  readonly target: string;
  readonly operation: string;
  readonly before: Record<string, unknown>;
  readonly requested: Record<string, unknown>;
  readonly verified: boolean;
  readonly verificationState: "VERIFIED" | "PENDING_VERIFICATION" | "FAILED";
  readonly fbtraceId?: string;
}

/** Status/status-enum values Meta accepts for campaign/adset mutation (§20, §21). */
export const META_STATUSES = ["ACTIVE", "PAUSED"] as const;
export type MetaStatus = (typeof META_STATUSES)[number];
