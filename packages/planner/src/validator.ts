import { Errors } from "@super-mcp/core";
import { assessPlan } from "@super-mcp/registry";
import { assertSafeData } from "./canonical.js";
import type { CapabilityNode, PlanProposal, PlanStep, PlannerPolicy } from "./types.js";

const OVERRIDE = new Set(["endpoint", "baseUrl", "host", "port", "proxy", "command", "url", "organizationId", "actorId", "approved", "policy"]);

export function assertDag(steps: readonly { id: string; dependencies: readonly string[] }[]): void {
  const ids = new Set(steps.map((step) => step.id));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(steps.map((step) => [step.id, step]));
  const walk = (id: string): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw Errors.planCycleDetected();
    visiting.add(id);
    for (const dependency of byId.get(id)?.dependencies ?? []) {
      if (!ids.has(dependency)) throw Errors.planInvalid("Plan dependency does not exist");
      walk(dependency);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const step of steps) walk(step.id);
}

export function validateProposalShape(proposal: PlanProposal, limits: { maxPlanSteps: number; maxToolCalls: number; maxDependencies: number }): void {
  assertSafeData(proposal);
  if (proposal.steps.length > limits.maxPlanSteps) throw Errors.planTooComplex("Plan has too many steps");
  if (proposal.steps.length > limits.maxToolCalls) throw Errors.blocked("Plan exceeds the tool call budget");
  const ids = new Set<string>();
  for (const step of proposal.steps) {
    if (!/^[a-zA-Z0-9._-]{1,80}$/u.test(step.id)) throw Errors.planInvalid("Step id is invalid");
    if (ids.has(step.id)) throw Errors.planInvalid("Step id is duplicated");
    ids.add(step.id);
    if ((step.dependencies?.length ?? 0) > limits.maxDependencies) throw Errors.planTooComplex("Step has too many dependencies");
    assertSafeData(step.input ?? {});
    for (const key of Object.keys(step.input ?? {})) {
      if (OVERRIDE.has(key)) throw Errors.blocked("Plan input cannot override tenant, endpoint, or policy");
    }
  }
  assertDag(proposal.steps.map((step) => ({ id: step.id, dependencies: step.dependencies ?? [] })));
}

export function assertKnownCapability(node: CapabilityNode | undefined, capabilityId: string): CapabilityNode {
  if (!node) throw Errors.blocked("Plan references an unknown capability");
  if (node.availability === "BLOCKED") throw Errors.blocked("Plan references a blocked capability");
  if (node.capabilityId !== capabilityId) throw Errors.planInvalid("Capability binding does not match");
  if (node.availability === "STALE") throw Errors.capabilityStale();
  if (node.availability === "UNAVAILABLE") throw Errors.capabilityUnavailable("Capability provider is unavailable");
  if (node.availability === "UNAUTHORIZED") throw Errors.forbidden("Planner permission does not grant the underlying capability");
  if (!node.selectable) throw Errors.blocked("Capability cannot be selected");
  return node;
}

export function decidePlan(steps: readonly PlanStep[], policy: PlannerPolicy, maxCostMinor?: number) {
  const highest = highestRisk(steps);
  const mutation = steps.some((step) => step.mutation);
  const unknown = steps.some((step) => step.costMinor === null);
  const estimated = unknown ? null : steps.reduce((sum, step) => sum + (step.costMinor ?? 0), 0);
  return {
    decision: assessPlan({
      highestRisk: highest,
      mutation,
      estimatedCostMinor: estimated,
      ...(maxCostMinor !== undefined ? { maxCostMinor } : {}),
      requireKnownCost: policy.requireKnownCost,
      blocked: false,
    }),
    estimated,
    highest,
    mutation,
  };
}

export function highestRisk(steps: readonly { risk: string }[]): "READ" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | "BLOCKED" {
  const order = ["READ", "LOW", "MEDIUM", "HIGH", "CRITICAL", "BLOCKED"];
  return steps.reduce<"READ" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | "BLOCKED">((current, step) => {
    const risk = order.includes(step.risk) ? step.risk as typeof current : "HIGH";
    return order.indexOf(risk) > order.indexOf(current) ? risk : current;
  }, "READ");
}

export function targetsOf(steps: readonly PlanStep[]): string[] {
  const targets: string[] = [];
  for (const step of steps) {
    for (const key of ["connectionId", "campaignId", "adAccountId", "bindingId", "sha", "serverId", "origin"]) {
      const value = step.input[key];
      if (typeof value === "string") targets.push(`${key}:${value}`);
    }
  }
  return targets.sort();
}
