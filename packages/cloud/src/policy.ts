import { Errors } from "@super-mcp/core";

/**
 * Future mutation categories. Phase 13 does not implement them.
 * When a later phase adds one, it must enter PolicyEngine as HIGH and approval-gated.
 * There is no cloud.admin shortcut.
 */
export const CLOUD_MUTATION_CATEGORIES = [
  "dns",
  "compute",
  "container_deployment",
  "storage",
  "network",
  "infrastructure",
  "production_deployment",
  "destructive",
] as const;

export type CloudMutationCategory = (typeof CLOUD_MUTATION_CATEGORIES)[number];

export function futureMutationPolicy(category: string): { readonly riskLevel: "HIGH"; readonly requiresApproval: true } {
  if (!(CLOUD_MUTATION_CATEGORIES as readonly string[]).includes(category)) {
    throw Errors.validation(`Unknown cloud mutation category: ${category}`);
  }
  return { riskLevel: "HIGH", requiresApproval: true };
}

/**
 * Reads are observations. Future mutations that are eventually consistent must be
 * allowed to remain pending — HTTP success is not proof.
 */
export const CLOUD_CONSISTENCY = {
  OBSERVED: "OBSERVED",
  PENDING_VERIFICATION: "PENDING_VERIFICATION",
} as const;

export type CloudConsistency = (typeof CLOUD_CONSISTENCY)[keyof typeof CLOUD_CONSISTENCY];
