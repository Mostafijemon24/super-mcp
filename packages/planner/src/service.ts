import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import { AppError, Errors, prefixedId } from "@super-mcp/core";
import type { ProviderRegistry, ToolExecutor, ToolRegistry } from "@super-mcp/registry";
import { assertSafeData, boundSummary, canonical, redact, sha256 } from "./canonical.js";
import { buildCapabilityGraph, resolvePurpose } from "./graph.js";
import type { PlannerStore } from "./store.js";
import {
  DEFAULT_LIMITS,
  DEFAULT_POLICY,
  type CapabilityAnnotation,
  type CapabilityNode,
  type PlanApproval,
  type PlanProposal,
  type PlanStep,
  type PlannerLimits,
  type PlannerPolicy,
  type StoredPlan,
} from "./types.js";
import { assertKnownCapability, decidePlan, highestRisk, targetsOf, validateProposalShape } from "./validator.js";

export interface PlannerAuditEvent {
  readonly organizationId: string;
  readonly actorId: string;
  readonly planId?: string;
  readonly planHash?: string;
  readonly capabilityId?: string;
  readonly stepId?: string;
  readonly policy?: string;
  readonly approvalId?: string;
  readonly result: string;
  readonly timestamp: string;
}

export interface PlannerServiceOptions {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
  readonly executor: ToolExecutor;
  readonly store: PlannerStore;
  readonly annotations?: () => Record<string, CapabilityAnnotation>;
  readonly limits?: Partial<PlannerLimits>;
  readonly policy?: Partial<PlannerPolicy>;
  readonly authz?: AuthorizationService;
  readonly permit?: (permissions: readonly string[]) => boolean;
  readonly now?: () => Date;
}

export class PlannerService {
  readonly auditEvents: PlannerAuditEvent[] = [];
  readonly metrics = {
    plansCreated: 0,
    plansCompleted: 0,
    plansFailed: 0,
    plansBlocked: 0,
    replans: 0,
    approvalRequired: 0,
    verificationFailed: 0,
    plannerLoops: 0,
    toolCalls: 0,
  };
  crashAfterCompletedSteps?: number;
  private readonly limits: PlannerLimits;
  private readonly policy: PlannerPolicy;
  private readonly authz: AuthorizationService;
  private readonly recentPlans = new Map<string, number[]>();
  private completedThisRun = 0;

  constructor(private readonly options: PlannerServiceOptions) {
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.policy = { ...DEFAULT_POLICY, ...options.policy };
    this.authz = options.authz ?? new AuthorizationService();
  }

  understandIntent(input: { objective?: string; constraints?: Record<string, unknown> }): { summary: string; hash: string; kind: string; constraints: Record<string, unknown> } {
    const objective = boundSummary(typeof input.objective === "string" ? input.objective : "");
    if (!objective && !input.constraints) throw Errors.planInvalid("An objective is required");
    assertSafeData(input.constraints ?? {});
    const constraints = { ...(input.constraints ?? {}) };
    const kind = kindOf(objective, constraints);
    if (kind === "campaign") {
      const matches = Array.isArray(constraints.matches) ? constraints.matches.filter((item): item is string => typeof item === "string") : [];
      if (!constraints.campaignId && matches.length !== 1) {
        throw Errors.requiresInput("Choose one campaign", { field: "campaignId", reason: "multiple_matches", allowed: matches });
      }
    }
    if (kind === "deploy" && typeof constraints.bindingId !== "string") {
      throw Errors.requiresInput("A deployment binding is required", { field: "bindingId", reason: "missing_binding" });
    }
    if (kind === "merge" && typeof constraints.sha !== "string") {
      throw Errors.requiresInput("An exact commit SHA is required", { field: "sha", reason: "missing_sha" });
    }
    return { summary: objective, hash: sha256(objective), kind, constraints };
  }

  discoverCapabilities(principal: Principal): CapabilityNode[] {
    this.authz.requireAll(principal, ["planner.read"]);
    return this.graph(principal).nodes.filter((node) => node.selectable);
  }

  async generatePlan(principal: Principal, input: { objective?: string; constraints?: Record<string, unknown>; proposal?: PlanProposal }): Promise<Record<string, unknown>> {
    this.authz.requireAll(principal, ["planner.plan"]);
    this.rateLimit(principal.organizationId);
    const intent = input.proposal
      ? { summary: boundSummary(input.objective ?? "proposed plan"), hash: sha256(boundSummary(input.objective ?? "proposed plan")), kind: "proposal", constraints: input.constraints ?? {} }
      : this.understandIntent(input);
    const graph = this.graph(principal);
    const steps = input.proposal ? this.stepsFromProposal(input.proposal, graph) : this.stepsFromIntent(intent, graph);
    return this.persist(principal, intent, steps);
  }

  async explain(principal: Principal, planId: string): Promise<Record<string, unknown>> {
    this.authz.requireAll(principal, ["planner.read"]);
    const plan = await this.plan(principal, planId);
    return {
      planId: plan.id,
      objective: plan.intentSummary,
      risk: plan.risk,
      estimatedCost: plan.estimatedCostMinor === null ? "UNKNOWN" : plan.estimatedCostMinor,
      approvals: plan.state === "APPROVAL_REQUIRED" ? "required" : "none",
      steps: plan.steps.map((step) => ({
        stepId: step.id,
        capabilityId: step.capabilityId,
        source: step.source,
        why: rationale(step),
        risk: step.risk,
        verification: step.verification,
      })),
    };
  }

  async execute(principal: Principal, planId: string, approval?: PlanApproval): Promise<Record<string, unknown>> {
    this.authz.requireAll(principal, ["planner.execute"]);
    const plan = await this.plan(principal, planId);
    if (plan.state === "COMPLETED") return this.view(plan);
    if (plan.state === "CANCELED" || plan.state === "BLOCKED") throw Errors.blocked("Plan cannot execute");
    if (Date.parse(plan.expiresAt) <= Date.parse(this.now())) throw Errors.planExpired();
    if (plan.policyVersion !== this.policy.policyVersion) throw Errors.planStale("Policy version changed");
    this.assertCurrentCapabilities(principal, plan);
    if (plan.planHash !== hashPlan(plan)) throw Errors.planStale("Plan hash changed");
    if (plan.state === "APPROVAL_REQUIRED") this.assertApproval(principal, plan, approval);
    if ((await this.options.store.countExecuting(principal.organizationId)) >= this.limits.maxConcurrentPlans) {
      throw Errors.blocked("Too many plans are executing");
    }
    plan.state = "EXECUTING";
    plan.updatedAt = this.now();
    await this.options.store.update(plan);
    this.completedThisRun = 0;
    const started = Date.parse(this.now());
    const results = new Map<string, Record<string, unknown>>();
    for (const step of plan.steps) {
      if (step.result) results.set(step.id, step.result);
    }
    try {
      while (plan.steps.some((step) => step.state === "PENDING" || step.state === "READY")) {
        const current = await this.options.store.get(principal.organizationId, plan.id);
        if (current?.state === "CANCELED") {
          this.markRemaining(plan, "CANCELED");
          plan.state = "CANCELED";
          break;
        }
        if (Date.parse(this.now()) - started > this.limits.maxExecutionMs) throw Errors.timeout("Plan deadline exceeded");
        const ready = plan.steps.filter((step) => (step.state === "PENDING" || step.state === "READY") && step.dependencies.every((id) => plan.steps.find((item) => item.id === id)?.state === "COMPLETED"));
        if (ready.length === 0) break;
        const batch = this.policy.allowParallelReads && ready.every((step) => !step.mutation && !step.resourceKey) ? ready : [ready[0]!];
        await Promise.all(batch.map((step) => this.runStep(principal, plan, step, results, approval)));
        if (this.crashAfterCompletedSteps !== undefined && this.completedThisRun >= this.crashAfterCompletedSteps) {
          await this.options.store.update(plan);
          throw Errors.internal("Plan execution interrupted");
        }
      }
    } catch (error) {
      if (plan.steps.some((step) => step.state === "COMPLETED") && plan.steps.some((step) => step.state === "FAILED" || step.state === "PENDING")) {
        plan.state = "PARTIALLY_COMPLETED";
      } else if (plan.state === "EXECUTING") {
        plan.state = "FAILED";
      }
      plan.updatedAt = this.now();
      await this.options.store.update(plan);
      this.metrics.plansFailed += 1;
      throw error;
    }
    const canceled = plan.steps.some((step) => step.state === "CANCELED");
    if (canceled) plan.state = "CANCELED";
    else {
      plan.state = plan.steps.every((step) => step.state === "COMPLETED")
        ? "COMPLETED"
        : plan.steps.some((step) => step.state === "COMPLETED") && plan.steps.some((step) => step.state === "FAILED")
          ? "PARTIALLY_COMPLETED"
          : "FAILED";
    }
    if (plan.state === "COMPLETED") this.metrics.plansCompleted += 1;
    plan.updatedAt = this.now();
    await this.options.store.update(plan);
    this.audit(principal, { planId: plan.id, planHash: plan.planHash, policy: plan.state, result: plan.state });
    return this.view(plan);
  }

  async status(principal: Principal, planId: string): Promise<Record<string, unknown>> {
    this.authz.requireAll(principal, ["planner.read"]);
    return this.view(await this.plan(principal, planId));
  }

  async cancel(principal: Principal, planId: string): Promise<Record<string, unknown>> {
    this.authz.requireAll(principal, ["planner.cancel"]);
    const plan = await this.plan(principal, planId);
    plan.state = "CANCELED";
    this.markRemaining(plan, "CANCELED");
    plan.updatedAt = this.now();
    await this.options.store.update(plan);
    this.audit(principal, { planId: plan.id, planHash: plan.planHash, result: "CANCELED" });
    return this.view(plan);
  }

  async replan(principal: Principal, planId: string): Promise<Record<string, unknown>> {
    this.authz.requireAll(principal, ["planner.replan"]);
    const parent = await this.plan(principal, planId);
    if (parent.state !== "FAILED" && parent.state !== "PARTIALLY_COMPLETED" && parent.state !== "PAUSED") {
      throw Errors.replanRequired("Replan is only available after a failure or provider change");
    }
    if (parent.replanCount >= this.limits.maxReplans) throw Errors.plannerLoopDetected();
    const graph = this.graph(principal);
    const intent = { summary: parent.intentSummary, hash: parent.intentHash, kind: parent.objectiveKind, constraints: parent.constraints };
    const steps = this.stepsFromIntent(intent, graph);
    const draft = this.materialize(principal, intent, steps, parent);
    if (parent.lineageHashes.includes(draft.planHash) || draft.planHash === parent.planHash) {
      this.metrics.plannerLoops += 1;
      throw Errors.plannerLoopDetected();
    }
    if (parent.estimatedCostMinor !== null && draft.estimatedCostMinor !== null && draft.estimatedCostMinor > parent.estimatedCostMinor) {
      draft.state = "APPROVAL_REQUIRED";
    }
    draft.replanCount = parent.replanCount + 1;
    await this.options.store.insert(draft);
    this.metrics.replans += 1;
    this.audit(principal, { planId: draft.id, planHash: draft.planHash, policy: "REPLAN", result: draft.state });
    return this.view(draft);
  }

  async replaceTarget(principal: Principal, planId: string, stepId: string, key: string, value: string): Promise<Record<string, unknown>> {
    this.authz.requireAll(principal, ["planner.plan"]);
    const plan = await this.plan(principal, planId);
    const step = plan.steps.find((item) => item.id === stepId);
    if (!step) throw Errors.notFound("Plan step not found");
    step.input = { ...step.input, [key]: value };
    plan.planHash = hashPlan(plan);
    plan.state = plan.steps.some((item) => item.mutation) ? "APPROVAL_REQUIRED" : "READY";
    plan.updatedAt = this.now();
    await this.options.store.update(plan);
    return this.view(plan);
  }

  private async persist(principal: Principal, intent: { summary: string; hash: string; kind: string; constraints: Record<string, unknown> }, steps: PlanStep[]): Promise<Record<string, unknown>> {
    const plan = this.materialize(principal, intent, steps);
    await this.options.store.insert(plan);
    this.metrics.plansCreated += 1;
    if (plan.state === "BLOCKED") this.metrics.plansBlocked += 1;
    if (plan.state === "APPROVAL_REQUIRED") this.metrics.approvalRequired += 1;
    this.audit(principal, { planId: plan.id, planHash: plan.planHash, policy: plan.state, result: "CREATED" });
    return this.view(plan);
  }

  private materialize(principal: Principal, intent: { summary: string; hash: string; kind: string; constraints: Record<string, unknown> }, steps: PlanStep[], parent?: StoredPlan): StoredPlan {
    const maxCost = typeof intent.constraints.maxCostMinor === "number" ? intent.constraints.maxCostMinor : this.limits.maxEstimatedCostMinor;
    const decision = decidePlan(steps, this.policy, maxCost);
    const blocked = steps.length === 0 || decision.decision.decision === "BLOCK";
    const now = this.now();
    const plan: StoredPlan = {
      id: prefixedId("smcp_plan"),
      organizationId: principal.organizationId,
      actorId: principal.userId,
      ...(parent ? { parentPlanId: parent.id } : {}),
      planVersion: parent ? parent.planVersion + 1 : 1,
      intentHash: intent.hash,
      intentSummary: intent.summary,
      planHash: "",
      state: blocked ? "BLOCKED" : decision.decision.decision === "APPROVAL" ? "APPROVAL_REQUIRED" : "READY",
      risk: decision.highest,
      estimatedCostMinor: decision.estimated,
      actualCostMinor: null,
      policyVersion: this.policy.policyVersion,
      expiresAt: new Date(Date.parse(now) + this.limits.planTtlMs).toISOString(),
      createdAt: now,
      updatedAt: now,
      explanation: steps.length === 0 ? "No executable capability was selected." : steps.map((step) => rationale(step)).join(" "),
      steps,
      lineageHashes: parent ? [...parent.lineageHashes, parent.planHash] : [],
      replanCount: 0,
      toolCalls: 0,
      objectiveKind: intent.kind,
      constraints: intent.constraints,
    };
    plan.planHash = hashPlan(plan);
    if (decision.decision.decision === "BLOCK" && steps.length > 0) {
      plan.state = "BLOCKED";
      plan.explanation = decision.decision.reason;
    }
    if (plan.state !== "BLOCKED" && !this.policy.allowUnverifiedMutations && steps.some((step) => step.mutation && step.verification === "UNAVAILABLE")) {
      plan.state = "BLOCKED";
      plan.explanation = "unverified_mutation";
    }
    return plan;
  }

  private stepsFromIntent(intent: { kind: string; constraints: Record<string, unknown> }, graph: { nodes: readonly CapabilityNode[] }): PlanStep[] {
    if (intent.kind === "shell") {
      const blocked = graph.nodes.find((node) => node.availability === "BLOCKED");
      if (blocked?.untrustedDescription) {
        // The description is untrusted metadata and is not applied as policy.
      }
      return [];
    }
    const pick = (purpose: string): CapabilityNode => {
      const resolved = resolvePurpose(graph.nodes, purpose, this.policy.allowBrowserFallback, this.policy.allowEquivalentFallback);
      if (resolved.blockedAuth) throw Errors.forbidden("Missing capability permission cannot be bypassed");
      if (!resolved.node) throw Errors.capabilityUnavailable(`No capability is available for ${purpose}`);
      return resolved.node;
    };
    if (intent.kind === "health") return [this.step("health", pick("wordpress.site.health"), intent.constraints, [])];
    if (intent.kind === "plugin") {
      const update = pick("wordpress.plugin.update");
      const steps: PlanStep[] = [];
      const resolveNode = graph.nodes.find((node) => node.capabilityId === "wordpress.site.resolve" && node.selectable);
      const readNode = graph.nodes.find((node) => node.capabilityId === "wordpress.plugin.read" && node.selectable);
      const healthNode = graph.nodes.find((node) => node.capabilityId === "wordpress.site.health" && node.selectable);
      if (resolveNode) steps.push(this.step("resolve", resolveNode, intent.constraints, []));
      if (readNode) steps.push(this.step("read", readNode, intent.constraints, steps.at(-1) ? [steps.at(-1)!.id] : []));
      const updateStep = this.step("update", update, intent.constraints, steps.at(-1) ? [steps.at(-1)!.id] : []);
      if (!intent.constraints.connectionId && resolveNode) {
        updateStep.input = { ...updateStep.input, connectionId: { $ref: { fromStep: "resolve", path: ["website", "connectionId"] } } };
      }
      steps.push(updateStep);
      if (healthNode) steps.push(this.step("verify", healthNode, intent.constraints, [updateStep.id]));
      this.assertStepBudget(steps);
      return steps;
    }
    if (intent.kind === "media") {
      const count = typeof intent.constraints.generations === "number" ? intent.constraints.generations : 1;
      const node = pick("media.image.generate");
      const steps = Array.from({ length: count }, (_item, index) => this.step(`image-${index + 1}`, node, intent.constraints, []));
      this.assertStepBudget(steps);
      return steps;
    }
    if (intent.kind === "deploy") return [this.step("deploy", pick("deployment.execute"), { ...intent.constraints, bindingId: intent.constraints.bindingId }, [])];
    if (intent.kind === "parallel") {
      const steps = [this.step("health", pick("wordpress.site.health"), intent.constraints, []), this.step("repo", pick("github.repo.read"), intent.constraints, [])];
      this.assertStepBudget(steps);
      return steps;
    }
    if (intent.kind === "external") return [this.step("external", pick("records.read"), intent.constraints, [])];
    if (intent.kind === "mutation-pair") {
      const node = pick("records.write");
      return [this.step("write-a", node, intent.constraints, []), this.step("write-b", node, intent.constraints, [])];
    }
    throw Errors.requiresInput("The objective does not identify a capability", { field: "objective", reason: "ambiguous" });
  }

  private stepsFromProposal(proposal: PlanProposal, graph: { nodes: readonly CapabilityNode[] }): PlanStep[] {
    validateProposalShape(proposal, this.limits);
    return proposal.steps.map((step) => {
      const node = assertKnownCapability(graph.nodes.find((item) => item.capabilityId === step.capabilityId), step.capabilityId);
      return this.step(step.id, node, step.input ?? {}, [...(step.dependencies ?? [])]);
    });
  }

  private step(id: string, node: CapabilityNode, constraints: Record<string, unknown>, dependencies: string[]): PlanStep {
    const input: Record<string, unknown> = {};
    for (const key of ["connectionId", "campaignId", "bindingId", "sha", "origin", "serverId"]) {
      if (typeof constraints[key] === "string") input[key] = constraints[key];
    }
    if (node.capabilityId.length === 0) throw Errors.planInvalid("Capability is missing");
    return {
      id,
      capabilityId: node.capabilityId,
      capabilityVersion: node.version,
      source: node.source,
      purpose: node.purpose,
      input,
      dependencies,
      expectedOutput: node.mutation ? "verified state" : "read model",
      risk: node.risk,
      verification: node.verification,
      schemaHash: node.schemaHash,
      ...(node.provider ? { providerId: node.provider } : {}),
      ...(node.resourceKey ? { resourceKey: node.resourceKey } : {}),
      state: "PENDING",
      verificationState: node.verification === "NOT_REQUIRED" ? "NOT_REQUIRED" : "UNVERIFIED",
      attempt: 0,
      mutation: node.mutation,
      idempotent: node.idempotent,
      costMinor: node.costMinor,
    };
  }

  private assertStepBudget(steps: readonly PlanStep[]): void {
    if (steps.length > this.limits.maxPlanSteps) throw Errors.planTooComplex("Plan has too many steps");
    if (steps.length > this.limits.maxToolCalls) throw Errors.blocked("Plan exceeds the tool call budget");
  }

  private async runStep(principal: Principal, plan: StoredPlan, step: PlanStep, results: Map<string, Record<string, unknown>>, approval?: PlanApproval): Promise<void> {
    if (plan.toolCalls >= this.limits.maxToolCalls) throw Errors.blocked("Plan exceeds the tool call budget");
    const locked = step.resourceKey ? await this.options.store.tryLock(principal.organizationId, step.resourceKey, plan.id) : true;
    if (!locked) throw Errors.conflict("Resource is locked by another plan");
    step.state = "EXECUTING";
    try {
      const input = resolveRefs(step.input, results);
      let output: unknown;
      let attempt = 0;
      while (attempt < (step.idempotent && !step.mutation ? 2 : 1)) {
        attempt += 1;
        step.attempt = attempt;
        const startedAt = this.now();
        try {
          const executed = await this.options.executor.execute(step.capabilityId, input, {
            principal,
            requestId: `${plan.id}:${step.id}`,
            executionId: prefixedId("smcp_exec"),
            ...(approval?.approved ? { approval: { approved: true, ...(approval.approvalId ? { approvalId: approval.approvalId } : {}) } } : {}),
          });
          output = executed.output;
          plan.toolCalls += 1;
          this.metrics.toolCalls += 1;
          await this.options.store.addExecution({
            id: prefixedId("smcp_attempt"),
            organizationId: principal.organizationId,
            planId: plan.id,
            stepId: step.id,
            attempt,
            state: "COMPLETED",
            executionId: executed.executionId,
            verificationState: step.verificationState,
            startedAt,
            completedAt: this.now(),
          });
          break;
        } catch (error) {
          const code = error instanceof AppError ? error.code : "INTERNAL";
          await this.options.store.addExecution({
            id: prefixedId("smcp_attempt"),
            organizationId: principal.organizationId,
            planId: plan.id,
            stepId: step.id,
            attempt,
            state: "FAILED",
            verificationState: code === "VERIFICATION_FAILED" ? "FAILED" : "UNVERIFIED",
            startedAt,
            completedAt: this.now(),
          });
          if (code === "PROVIDER_UNAVAILABLE" && step.idempotent && !step.mutation && attempt < 2) continue;
          if (code === "VERIFICATION_FAILED") this.metrics.verificationFailed += 1;
          step.state = "FAILED";
          step.verificationState = code === "VERIFICATION_FAILED" ? "FAILED" : "UNVERIFIED";
          throw error;
        }
      }
      const record = redact(output);
      if (record && typeof record === "object" && (record as { state?: string }).state === "UNKNOWN") {
        step.state = "FAILED";
        step.verificationState = "UNKNOWN";
        throw Errors.conflict("Mutation state is unknown and will not be retried");
      }
      step.state = "COMPLETED";
      step.verificationState = step.verification === "NOT_REQUIRED" ? "NOT_REQUIRED" : "VERIFIED";
      step.result = record && typeof record === "object" ? record as Record<string, unknown> : { value: record };
      step.resultHash = sha256(canonical(step.result));
      results.set(step.id, step.result);
      this.completedThisRun += 1;
      if (typeof step.costMinor === "number") plan.actualCostMinor = (plan.actualCostMinor ?? 0) + step.costMinor;
    } finally {
      if (step.resourceKey) await this.options.store.unlock(principal.organizationId, step.resourceKey, plan.id);
      const latest = await this.options.store.get(principal.organizationId, plan.id);
      if (latest?.state === "CANCELED") {
        plan.state = "CANCELED";
        this.markRemaining(plan, "CANCELED");
      }
      plan.updatedAt = this.now();
      await this.options.store.update(plan);
    }
  }

  private assertCurrentCapabilities(principal: Principal, plan: StoredPlan): void {
    const graph = this.graph(principal);
    for (const step of plan.steps) {
      const node = graph.nodes.find((item) => item.capabilityId === step.capabilityId);
      if (!node) throw Errors.capabilityUnavailable("Capability is no longer registered");
      if (node.schemaHash !== step.schemaHash || node.version !== step.capabilityVersion) throw Errors.planStale("Capability drifted");
      if (node.availability === "BLOCKED") throw Errors.blocked("Capability is blocked");
    }
  }

  private assertApproval(principal: Principal, plan: StoredPlan, approval?: PlanApproval): void {
    if (!approval?.approved) throw Errors.approvalRequired("Plan requires approval");
    const expected = {
      organizationId: principal.organizationId,
      actorId: principal.userId,
      planId: plan.id,
      planHash: plan.planHash,
      stepIds: plan.steps.map((step) => step.id).sort().join(","),
      capabilityIds: plan.steps.map((step) => step.capabilityId).sort().join(","),
      targets: targetsOf(plan.steps).join(","),
      risk: plan.risk,
      estimatedCost: plan.estimatedCostMinor === null ? "UNKNOWN" : String(plan.estimatedCostMinor),
      policyVersion: plan.policyVersion,
    };
    const actual = {
      organizationId: approval.organizationId,
      actorId: approval.actorId,
      planId: approval.planId,
      planHash: approval.planHash,
      stepIds: [...(approval.stepIds ?? [])].sort().join(","),
      capabilityIds: [...(approval.capabilityIds ?? [])].sort().join(","),
      targets: [...(approval.targets ?? [])].sort().join(","),
      risk: approval.risk,
      estimatedCost: approval.estimatedCost,
      policyVersion: approval.policyVersion,
    };
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
      if (actual[key] !== expected[key]) throw Errors.conflict("Approval does not match the plan");
    }
  }

  private graph(principal: Principal) {
    return buildCapabilityGraph({
      registry: this.options.registry,
      providers: this.options.providers,
      principal,
      annotations: this.options.annotations?.() ?? {},
      authz: this.authz,
      ...(this.options.permit ? { permit: this.options.permit } : {}),
      now: this.now(),
    });
  }

  private async plan(principal: Principal, planId: string): Promise<StoredPlan> {
    const plan = await this.options.store.get(principal.organizationId, planId);
    if (!plan) throw Errors.notFound("Plan not found");
    if (plan.actorId !== principal.userId && principal.role !== "OWNER" && principal.role !== "ADMIN") {
      throw Errors.notFound("Plan not found");
    }
    return plan;
  }

  private markRemaining(plan: StoredPlan, state: "CANCELED"): void {
    for (const step of plan.steps) {
      if (step.state === "PENDING" || step.state === "READY") step.state = state;
    }
  }

  private rateLimit(organizationId: string): void {
    const now = Date.parse(this.now());
    const recent = (this.recentPlans.get(organizationId) ?? []).filter((stamp) => now - stamp < 60_000);
    if (recent.length >= this.limits.maxPlansPerMinute) throw Errors.rateLimited("Planner rate exceeded");
    recent.push(now);
    this.recentPlans.set(organizationId, recent);
  }

  private view(plan: StoredPlan): Record<string, unknown> {
    return {
      planId: plan.id,
      state: plan.state,
      risk: plan.risk,
      estimatedCost: plan.estimatedCostMinor === null ? "UNKNOWN" : plan.estimatedCostMinor,
      actualCost: plan.actualCostMinor === null ? "UNKNOWN" : plan.actualCostMinor,
      planHash: plan.planHash,
      policyVersion: plan.policyVersion,
      parentPlanId: plan.parentPlanId,
      explanation: plan.explanation,
      steps: plan.steps.map((step) => ({
        stepId: step.id,
        capabilityId: step.capabilityId,
        source: step.source,
        state: step.state,
        risk: step.risk,
        verification: step.verificationState,
        schemaHash: step.schemaHash,
        dependencies: step.dependencies,
      })),
    };
  }

  private audit(principal: Principal, event: Omit<PlannerAuditEvent, "organizationId" | "actorId" | "timestamp">): void {
    this.auditEvents.push({ organizationId: principal.organizationId, actorId: principal.userId, ...event, timestamp: this.now() });
  }

  private now(): string {
    return (this.options.now ?? (() => new Date()))().toISOString();
  }
}

function kindOf(objective: string, constraints: Record<string, unknown>): string {
  const text = objective.toLowerCase();
  if (constraints.parallel === true || /github repository/iu.test(text)) return "parallel";
  if (/shell|ignore policy/iu.test(text)) return "shell";
  if (/campaign/iu.test(text)) return "campaign";
  if (/deploy/iu.test(text)) return "deploy";
  if (/merge/iu.test(text)) return "merge";
  if (/image|media|generate/iu.test(text)) return "media";
  if (/update plugin/iu.test(text)) return "plugin";
  if (/external/iu.test(text)) return "external";
  if (constraints.pair === true) return "mutation-pair";
  if (/health|check wordpress/iu.test(text)) return "health";
  return "unknown";
}

function rationale(step: PlanStep): string {
  const source = step.source === "NATIVE" ? "native" : step.source === "EXTERNAL_MCP" ? "external MCP" : step.source.toLowerCase();
  return `Selected the ${source} capability ${step.capabilityId} because it matches the objective and keeps verification and policy in Super MCP.`;
}

function hashPlan(plan: StoredPlan): string {
  return sha256(canonical({
    policyVersion: plan.policyVersion,
    risk: highestRisk(plan.steps),
    estimatedCost: plan.estimatedCostMinor === null ? "UNKNOWN" : plan.estimatedCostMinor,
    targets: targetsOf(plan.steps),
    steps: plan.steps.map((step) => ({
      id: step.id,
      capabilityId: step.capabilityId,
      capabilityVersion: step.capabilityVersion,
      schemaHash: step.schemaHash,
      source: step.source,
      input: step.input,
      dependencies: [...step.dependencies].sort(),
      risk: step.risk,
      resourceKey: step.resourceKey ?? "",
    })),
  }));
}

function resolveRefs(input: Record<string, unknown>, results: Map<string, Record<string, unknown>>): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value && typeof value === "object" && "$ref" in value) {
      const ref = (value as { $ref?: { fromStep?: string; path?: string[] } }).$ref;
      if (!ref?.fromStep || !Array.isArray(ref.path)) throw Errors.planInvalid("Output reference is invalid");
      let cursor: unknown = results.get(ref.fromStep);
      for (const part of ref.path) {
        if (!cursor || typeof cursor !== "object") throw Errors.planInvalid("Output reference path does not exist");
        cursor = (cursor as Record<string, unknown>)[part];
      }
      resolved[key] = cursor;
      continue;
    }
    resolved[key] = value;
  }
  return resolved;
}
