import { PolicyDecision } from "@super-mcp/core";
import type { Principal } from "@super-mcp/authorization";
import type { ExecutionContext, ToolDefinition } from "./types.js";

/** §213 — per-organization tool policy. `allowedTools: null` means "all allowed". */
export interface OrgToolPolicy {
  readonly allowedTools?: readonly string[] | null;
  readonly deniedTools: readonly string[];
}

export interface OrgPolicyProvider {
  getPolicy(organizationId: string): Promise<OrgToolPolicy>;
}

/** A permissive default used when no org policy source is wired. */
export class AllowAllOrgPolicyProvider implements OrgPolicyProvider {
  async getPolicy(): Promise<OrgToolPolicy> {
    return { allowedTools: null, deniedTools: [] };
  }
}

export interface PolicyInput {
  readonly tool: ToolDefinition;
  readonly principal: Principal;
  readonly orgPolicy: OrgToolPolicy;
  readonly context: ExecutionContext;
}

export interface PolicyEngine {
  evaluate(input: PolicyInput): PolicyDecision;
}

/**
 * DefaultPolicyEngine (§214–215). Evaluates org allow/deny lists (deny wins, §60)
 * and approval requirements (risk + explicit `requiresApproval`, §43–44).
 */
export class DefaultPolicyEngine implements PolicyEngine {
  evaluate({ tool, orgPolicy, context }: PolicyInput): PolicyDecision {
    // Deny takes precedence over allow (§60).
    if (orgPolicy.deniedTools.includes(tool.id)) return PolicyDecision.DENY;
    if (orgPolicy.allowedTools != null && !orgPolicy.allowedTools.includes(tool.id)) {
      return PolicyDecision.DENY;
    }

    const highRisk = tool.riskLevel === "HIGH" || tool.riskLevel === "CRITICAL";
    if ((tool.requiresApproval || highRisk) && !context.approval?.approved) {
      return PolicyDecision.REQUIRE_APPROVAL;
    }

    return PolicyDecision.ALLOW;
  }
}

/** Spend and quota rules for a media operation. Costs are integer minor units. */
export interface MediaSpendLimits {
  readonly maxCostPerOperationMinor: number;
  readonly maxCostPerDayMinor: number;
  readonly maxOutputCount: number;
  readonly maxLongEdge: number;
  readonly approvalCostMinor: number;
  readonly maxDailyJobs: number;
  readonly maxConcurrentJobs: number;
}

export interface MediaSpendInput {
  readonly estimatedCostMinor: number;
  readonly outputCount: number;
  readonly longEdge: number;
  readonly dailySpendMinor: number;
  readonly dailyJobs: number;
  readonly runningJobs: number;
  readonly limits: MediaSpendLimits;
}

export type MediaSpendDecision =
  | { readonly decision: "ALLOW" }
  | { readonly decision: "APPROVAL"; readonly reason: string }
  | { readonly decision: "COST_LIMIT"; readonly reason: string }
  | { readonly decision: "QUOTA"; readonly reason: string }
  | { readonly decision: "VALIDATION"; readonly reason: string };

/**
 * Media spend policy. This does not replace tool allow/deny. It decides whether
 * a typed image operation may spend money. Unknown or non-integer costs are blocked.
 */
export function assessMediaSpend(input: MediaSpendInput): MediaSpendDecision {
  const cost = input.estimatedCostMinor;
  if (!Number.isSafeInteger(cost) || cost < 0) {
    return { decision: "COST_LIMIT", reason: "unknown_cost" };
  }
  if (!Number.isSafeInteger(input.outputCount) || input.outputCount < 1) {
    return { decision: "VALIDATION", reason: "output_count" };
  }
  if (input.outputCount > input.limits.maxOutputCount) {
    return { decision: "VALIDATION", reason: "output_count" };
  }
  if (input.longEdge > input.limits.maxLongEdge) {
    return { decision: "VALIDATION", reason: "resolution" };
  }
  if (cost > input.limits.maxCostPerOperationMinor) {
    return { decision: "COST_LIMIT", reason: "operation" };
  }
  if (input.dailySpendMinor + cost > input.limits.maxCostPerDayMinor || input.dailyJobs >= input.limits.maxDailyJobs) {
    return { decision: "QUOTA", reason: "daily" };
  }
  if (input.runningJobs >= input.limits.maxConcurrentJobs) {
    return { decision: "QUOTA", reason: "concurrent" };
  }
  if (cost > input.limits.approvalCostMinor || input.outputCount > 1 || input.longEdge >= 2048) {
    return { decision: "APPROVAL", reason: "cost_or_size" };
  }
  return { decision: "ALLOW" };
}

export const FEDERATION_POLICY_VERSION = "federation-policy-1";

export interface FederationPolicyInput {
  readonly risk: "LOW" | "MEDIUM" | "HIGH" | "BLOCKED" | "REVIEW_REQUIRED";
  readonly enabled: boolean;
  readonly mutation: boolean;
  readonly trust: "UNTRUSTED" | "REVIEWED" | "TRUSTED";
}

export type FederationPolicyDecision =
  | { readonly decision: "ALLOW" }
  | { readonly decision: "APPROVAL"; readonly reason: string }
  | { readonly decision: "BLOCK"; readonly reason: string }
  | { readonly decision: "REVIEW"; readonly reason: string };

/**
 * External MCP policy. Trust never grants execution. Blocked tools stay blocked.
 * Mutations and high-risk tools still need approval.
 */
export function assessFederation(input: FederationPolicyInput): FederationPolicyDecision {
  if (input.risk === "BLOCKED") return { decision: "BLOCK", reason: "blocked_tool" };
  if (!input.enabled || input.risk === "REVIEW_REQUIRED") return { decision: "REVIEW", reason: "not_enabled" };
  if (input.mutation || input.risk === "HIGH" || input.risk === "MEDIUM") {
    return { decision: "APPROVAL", reason: "mutation_or_risk" };
  }
  return { decision: "ALLOW" };
}

export const PLANNER_POLICY_VERSION = "planner-policy-1";

export interface PlanPolicyInput {
  readonly highestRisk: "READ" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | "BLOCKED";
  readonly mutation: boolean;
  readonly estimatedCostMinor: number | null;
  readonly maxCostMinor?: number;
  readonly requireKnownCost: boolean;
  readonly blocked: boolean;
}

export type PlanPolicyDecision =
  | { readonly decision: "ALLOW" }
  | { readonly decision: "APPROVAL"; readonly reason: string }
  | { readonly decision: "BLOCK"; readonly reason: string };

/** Plan-level policy. A model proposal cannot change this decision. */
export function assessPlan(input: PlanPolicyInput): PlanPolicyDecision {
  if (input.blocked || input.highestRisk === "BLOCKED") return { decision: "BLOCK", reason: "blocked_capability" };
  if (input.requireKnownCost && input.estimatedCostMinor === null) return { decision: "BLOCK", reason: "unknown_cost" };
  if (input.maxCostMinor !== undefined && input.estimatedCostMinor !== null && input.estimatedCostMinor > input.maxCostMinor) {
    return { decision: "BLOCK", reason: "cost_limit" };
  }
  if (input.mutation || input.highestRisk === "HIGH" || input.highestRisk === "CRITICAL" || input.highestRisk === "MEDIUM") {
    return { decision: "APPROVAL", reason: "mutation_or_risk" };
  }
  return { decision: "ALLOW" };
}
