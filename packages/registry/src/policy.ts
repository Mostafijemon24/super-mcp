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
