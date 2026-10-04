import { createHash, randomUUID } from "node:crypto";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import { rejectProviderUrl } from "@super-mcp/cloud";
import { AppError, Errors, Logger, toAppError } from "@super-mcp/core";
import { resolveRegion } from "@super-mcp/aws";
import { assertArnScope, ecrRepositoryName, taskDefinitionIdentity } from "./arn.js";
import { assertChecksAcceptable, assertWorkflowAcceptable } from "./checks.js";
import {
  awsManagedRollbackActive,
  decideHealth,
  isVerifiedGood,
  judgeRecovery,
  selectRollbackCandidate,
} from "./health.js";
import { requireImmutableImage } from "./image.js";
import type { EcsDeploymentPort, GitHubDeploymentPort } from "./ports.js";
import { judgeRollout, verificationOf } from "./rollout.js";
import type { DeploymentStore, StoreScope } from "./store.js";
import {
  DeploymentStatus,
  type DeploymentApproval,
  type DeploymentBinding,
  type DeploymentEnvironment,
  type DeploymentRecord,
  type EcsServiceSnapshot,
  type HealthStatus,
  type RollbackApproval,
  type TaskDefinitionSnapshot,
} from "./types.js";

const LOCK_TTL_MS = 15 * 60 * 1000;

export interface CreateBindingInput {
  readonly name: string;
  readonly environment: DeploymentEnvironment;
  readonly githubConnectionId: string;
  readonly repository: string;
  readonly awsConnectionId: string;
  readonly region: string;
  readonly cluster: string;
  readonly service: string;
  readonly ecrRepository: string;
  readonly taskDefinitionFamily: string;
  readonly containerName: string;
}

export interface PlanInput {
  readonly bindingId: string;
  readonly commitSha: string;
  readonly taskDefinitionArn: string;
  readonly workflowRunId?: number;
}

export interface ExecuteInput extends PlanInput {
  readonly approval: DeploymentApproval;
}

export interface RollbackInput {
  readonly deploymentId: string;
  readonly rollbackTargetDeploymentId?: string;
  readonly taskDefinitionArn?: string;
  readonly accountId?: string;
  readonly roleArn?: string;
  readonly region?: string;
  readonly cluster?: string;
  readonly service?: string;
  readonly healthUrl?: string;
  readonly healthEndpoint?: string;
  readonly approval?: RollbackApproval;
}

export interface DeploymentServiceDeps {
  readonly store: DeploymentStore;
  readonly github: GitHubDeploymentPort;
  readonly ecs: EcsDeploymentPort;
  readonly authz?: AuthorizationService;
  readonly logger?: Logger;
  readonly now?: () => number;
  readonly verification?: {
    readonly initialDelayMs: number;
    readonly intervalMs: number;
    readonly maxPolls: number;
    readonly sleep: (ms: number) => Promise<void>;
  };
}

interface Inspection {
  readonly binding: DeploymentBinding;
  readonly commitSha: string;
  readonly workflowRunId?: number;
  readonly workflowConclusion?: string;
  readonly taskDefinition: TaskDefinitionSnapshot;
  readonly imageDigest: string;
  readonly service: EcsServiceSnapshot;
}

/**
 * GitHub commit → bound ECS service. The request identifies the binding, the
 * commit, and the task definition. Account, region, cluster, and service come
 * from the binding. UpdateService changes only the task definition.
 */
export class DeploymentService {
  private readonly authz: AuthorizationService;
  private readonly now: () => number;
  private readonly verification: NonNullable<DeploymentServiceDeps["verification"]>;

  constructor(private readonly deps: DeploymentServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.now = deps.now ?? Date.now;
    this.verification = deps.verification ?? {
      initialDelayMs: 2_000,
      intervalMs: 5_000,
      maxPolls: 6,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };
  }

  async createBinding(principal: Principal, input: CreateBindingInput): Promise<DeploymentBinding> {
    this.authz.requirePermission(principal, "deployment.binding.create");
    rejectProviderUrl(input.cluster, "cluster");
    rejectProviderUrl(input.service, "service");
    rejectProviderUrl(input.ecrRepository, "ecrRepository");
    const repository = await this.deps.github.resolveRepository(principal, input.githubConnectionId, input.repository);
    const account = await this.deps.ecs.describeAccount(principal, input.awsConnectionId);
    const region = resolveRegion(account.regions, input.region);
    const scope = { partition: account.partition, region, accountId: account.accountId };
    const cluster = one(
      await this.deps.ecs.listClusters(principal, input.awsConnectionId, account.accountId, region),
      input.cluster,
      "ECS cluster",
    );
    assertArnScope(cluster.arn, { ...scope, service: "ecs" });
    const service = one(
      await this.deps.ecs.listServices(principal, input.awsConnectionId, account.accountId, region, cluster.name),
      input.service,
      "ECS service",
    );
    assertArnScope(service.arn, { ...scope, service: "ecs" });
    if (!service.taskDefinitionArn) throw Errors.blocked("ECS service has no task definition");
    const current = taskDefinitionIdentity(service.taskDefinitionArn, scope);
    if (current.family !== input.taskDefinitionFamily) {
      throw Errors.blocked("Task definition family is not the family used by the bound service");
    }
    const definition = await this.deps.ecs.describeTaskDefinition(
      principal,
      input.awsConnectionId,
      account.accountId,
      region,
      service.taskDefinitionArn,
    );
    if (definition.status !== "ACTIVE") throw Errors.blocked("Task definition is not ACTIVE");
    if (!definition.containers.some((container) => container.name === input.containerName)) {
      throw Errors.blocked("Container is not in the service task definition");
    }
    const repositoryRef = one(
      await this.deps.ecs.listRepositories(principal, input.awsConnectionId, account.accountId, region),
      input.ecrRepository,
      "ECR repository",
    );
    assertArnScope(repositoryRef.arn, { ...scope, service: "ecr" });
    const binding = await this.deps.store.createBinding(this.scope(principal), {
        organizationId: principal.organizationId,
        name: input.name,
        environment: input.environment,
        githubConnectionId: input.githubConnectionId,
        githubRepositoryId: repository.repositoryId,
        githubRepositoryFullName: repository.fullName,
        githubInstallationId: repository.installationId,
        awsConnectionId: input.awsConnectionId,
        awsAccountId: account.accountId,
        awsRegion: region,
        ecsClusterArn: cluster.arn,
        ecsServiceArn: service.arn,
        ecrRepositoryArn: repositoryRef.arn,
        taskDefinitionFamily: input.taskDefinitionFamily,
        containerName: input.containerName,
        createdBy: principal.userId,
      },
      new Date(this.now()).toISOString(),
    );
    this.log("deployment.binding.created", principal, { bindingId: binding.id, environment: binding.environment });
    return binding;
  }

  async getBinding(principal: Principal, bindingId: string): Promise<DeploymentBinding> {
    this.authz.requirePermission(principal, "deployment.binding.read");
    return this.requireBinding(principal, bindingId);
  }

  async listBindings(principal: Principal): Promise<DeploymentBinding[]> {
    this.authz.requirePermission(principal, "deployment.binding.read");
    return this.deps.store.listBindings(this.scope(principal));
  }

  async renameBinding(principal: Principal, bindingId: string, name: string): Promise<DeploymentBinding> {
    this.authz.requirePermission(principal, "deployment.binding.update");
    const updated = await this.deps.store.renameBinding(
      this.scope(principal),
      bindingId,
      name,
      new Date(this.now()).toISOString(),
    );
    if (!updated) throw Errors.notFound("Deployment binding not found");
    return updated;
  }

  async disableBinding(principal: Principal, bindingId: string): Promise<DeploymentBinding> {
    this.authz.requirePermission(principal, "deployment.binding.update");
    const updated = await this.deps.store.disableBinding(
      this.scope(principal),
      bindingId,
      new Date(this.now()).toISOString(),
    );
    if (!updated) throw Errors.notFound("Deployment binding not found");
    return updated;
  }

  async plan(principal: Principal, input: PlanInput) {
    this.authz.requirePermission(principal, "deployment.plan");
    const inspection = await this.inspect(principal, input);
    this.log("deployment.plan.created", principal, {
      bindingId: inspection.binding.id,
      environment: inspection.binding.environment,
      commitSha: inspection.commitSha,
    });
    return {
      status: DeploymentStatus.PLAN_CREATED,
      binding: publicBinding(inspection.binding),
      source: {
        commitSha: inspection.commitSha,
        ...(inspection.workflowRunId !== undefined ? { workflowRunId: inspection.workflowRunId } : {}),
        ...(inspection.workflowConclusion ? { workflowConclusion: inspection.workflowConclusion } : {}),
        checksStatus: "acceptable",
      },
      artifact: {
        taskDefinitionArn: inspection.taskDefinition.taskDefinitionArn,
        family: inspection.taskDefinition.family,
        revision: inspection.taskDefinition.revision,
        ecrRepository: inspection.binding.ecrRepositoryArn,
        imageDigest: inspection.imageDigest,
      },
      current: currentState(inspection.service),
      target: {
        taskDefinition: inspection.taskDefinition.taskDefinitionArn,
        revision: inspection.taskDefinition.revision,
        imageDigest: inspection.imageDigest,
      },
      risk: {
        environment: inspection.binding.environment,
        riskLevel: "HIGH" as const,
        requiresApproval: true,
      },
    };
  }

  async execute(principal: Principal, input: ExecuteInput, approvalId?: string) {
    this.authz.requirePermission(principal, "deployment.execute");
    const bound = await this.requireBinding(principal, input.bindingId);
    const key = requestKey(principal.organizationId, bound.id, input.commitSha, input.taskDefinitionArn, bound.environment);
    const existing = await this.deps.store.findByIdempotency(this.scope(principal), key);
    if (existing) return present(existing);
    const inspection = await this.inspect(principal, input);
    assertApproval(input, inspection);
    const nowIso = new Date(this.now()).toISOString();
    const inserted = await this.deps.store.insertDeployment(
      this.scope(principal),
      {
        id: randomUUID(),
        organizationId: principal.organizationId,
        bindingId: inspection.binding.id,
        actorId: principal.userId,
        environment: inspection.binding.environment,
        commitSha: inspection.commitSha,
        ...(inspection.workflowRunId !== undefined ? { workflowRunId: String(inspection.workflowRunId) } : {}),
        currentTaskDefinition: inspection.service.taskDefinitionArn ?? "",
        targetTaskDefinition: inspection.taskDefinition.taskDefinitionArn,
        targetImageDigest: inspection.imageDigest,
        awsAccountId: inspection.binding.awsAccountId,
        awsRegion: inspection.binding.awsRegion,
        ecsClusterArn: inspection.binding.ecsClusterArn,
        ecsServiceArn: inspection.binding.ecsServiceArn,
        ...(approvalId ? { approvalId } : {}),
        idempotencyKey: requestKey(
          principal.organizationId,
          inspection.binding.id,
          inspection.commitSha,
          inspection.taskDefinition.taskDefinitionArn,
          inspection.binding.environment,
        ),
      },
      nowIso,
    );
    if (!inserted.created) return present(inserted.row);
    const deployment = inserted.row;
    const lockKey = lockIdentity(inspection.binding);
    const locked = await this.deps.store.acquireLock(
      this.scope(principal),
      lockKey,
      deployment.id,
      this.now(),
      LOCK_TTL_MS,
    );
    if (!locked) {
      await this.move(principal, deployment, DeploymentStatus.APPROVED, DeploymentStatus.CONFLICT, {
        failureCode: "CONFLICT",
        failureReason: "A deployment is already in progress for this ECS service",
      });
      throw Errors.conflict("A deployment is already in progress for this ECS service", { deploymentId: deployment.id });
    }
    await this.move(principal, deployment, DeploymentStatus.APPROVED, DeploymentStatus.EXECUTING, {
      startedAt: new Date(this.now()).toISOString(),
    });
    this.log("deployment.execution.started", principal, {
      deploymentId: deployment.id,
      bindingId: inspection.binding.id,
      environment: inspection.binding.environment,
      commitSha: inspection.commitSha,
    });
    try {
      await this.mutate(principal, inspection);
    } catch (error) {
      const app = toAppError(error);
      if (!(await this.mutationMayHaveLanded(principal, inspection, app))) {
        await this.move(principal, deployment, DeploymentStatus.EXECUTING, DeploymentStatus.FAILED, {
          failureCode: app.code,
          failureReason: app.message,
        });
        await this.deps.store.releaseLock(this.scope(principal), lockKey, deployment.id);
        throw app;
      }
    }
    let judged: Awaited<ReturnType<DeploymentService["poll"]>>;
    try {
      judged = await this.poll(principal, inspection);
    } catch (error) {
      const app = toAppError(error);
      await this.move(principal, deployment, DeploymentStatus.EXECUTING, DeploymentStatus.FAILED, {
        failureCode: app.code,
        failureReason: app.message,
      });
      await this.deps.store.releaseLock(this.scope(principal), lockKey, deployment.id);
      throw app;
    }
    if (judged.judgment === "DEPLOYED") {
      const observedAt = new Date(this.now()).toISOString();
      const decision = decideHealth({
        service: judged.service,
        expectedTaskDefinitionArn: inspection.taskDefinition.taskDefinitionArn,
        expectedImageDigest: inspection.imageDigest,
        liveImageDigest: inspection.imageDigest,
        previous: "UNKNOWN",
      });
      const done = await this.move(principal, deployment, DeploymentStatus.EXECUTING, DeploymentStatus.DEPLOYED, {
        verification: judged.verification,
        healthStatus: "HEALTHY",
        verifiedGoodAt: observedAt,
        healthEvidence: decision.evidence,
        healthObservedAt: observedAt,
        ...(decision.ecsRolloutState ? { ecsRolloutState: decision.ecsRolloutState } : {}),
        ...(decision.ecsDeploymentStatus ? { ecsDeploymentStatus: decision.ecsDeploymentStatus } : {}),
      });
      await this.deps.store.releaseLock(this.scope(principal), lockKey, deployment.id);
      this.log("deployment.completed", principal, { deploymentId: deployment.id, bindingId: inspection.binding.id });
      return present(done);
    }
    if (judged.judgment === "VERIFICATION_FAILED") {
      const observedAt = new Date(this.now()).toISOString();
      const decision = decideHealth({
        service: judged.service,
        expectedTaskDefinitionArn: inspection.taskDefinition.taskDefinitionArn,
        expectedImageDigest: inspection.imageDigest,
        previous: "UNKNOWN",
      });
      await this.move(principal, deployment, DeploymentStatus.EXECUTING, DeploymentStatus.VERIFICATION_FAILED, {
        verification: judged.verification,
        failureCode: "VERIFICATION_FAILED",
        failureReason: "ECS did not reach the approved task definition",
        healthStatus: "FAILED",
        healthEvidence: decision.evidence,
        healthObservedAt: observedAt,
        ...(decision.ecsRolloutState ? { ecsRolloutState: decision.ecsRolloutState } : {}),
        ...(decision.ecsDeploymentStatus ? { ecsDeploymentStatus: decision.ecsDeploymentStatus } : {}),
      });
      await this.deps.store.releaseLock(this.scope(principal), lockKey, deployment.id);
      this.log("deployment.verification.failed", principal, { deploymentId: deployment.id, bindingId: inspection.binding.id });
      throw Errors.verificationFailed("ECS did not reach the approved task definition", { deploymentId: deployment.id });
    }
    const pending = await this.move(principal, deployment, DeploymentStatus.EXECUTING, DeploymentStatus.PENDING_VERIFICATION, {
      verification: judged.verification,
    });
    this.log("deployment.verification.pending", principal, { deploymentId: deployment.id, bindingId: inspection.binding.id });
    return present(pending);
  }

  async verify(principal: Principal, deploymentId: string) {
    this.authz.requirePermission(principal, "deployment.plan");
    const row = await this.deps.store.getDeployment(this.scope(principal), deploymentId);
    if (!row) throw Errors.notFound("Deployment not found");
    const binding = await this.requireBinding(principal, row.bindingId);
    const live = await this.deps.ecs.describeService(
      principal,
      binding.awsConnectionId,
      binding.awsAccountId,
      binding.awsRegion,
      binding.ecsClusterArn,
      binding.ecsServiceArn,
    );
    const judgment = judgeRollout(live, row.targetTaskDefinition);
    const verification = verificationOf(live, row.targetTaskDefinition);
    if (judgment === "DEPLOYED" && row.status === DeploymentStatus.VERIFICATION_FAILED) {
      throw Errors.verificationFailed("A failed deployment is not marked deployed without a new execution", {
        deploymentId: row.id,
      });
    }
    if (judgment === "VERIFICATION_FAILED") {
      if (row.status === DeploymentStatus.DEPLOYED || row.status === DeploymentStatus.PENDING_VERIFICATION) {
        await this.move(principal, row, row.status, DeploymentStatus.VERIFICATION_FAILED, {
          verification,
          failureCode: "VERIFICATION_FAILED",
          failureReason: "Independent read does not match the target task definition",
        });
      }
      throw Errors.verificationFailed("Independent read does not match the target task definition", {
        deploymentId: row.id,
      });
    }
    if (judgment === "DEPLOYED" && row.status === DeploymentStatus.PENDING_VERIFICATION) {
      const done = await this.move(principal, row, row.status, DeploymentStatus.DEPLOYED, { verification });
      await this.deps.store.releaseLock(this.scope(principal), lockIdentity(binding), row.id);
      return present(done);
    }
    return present({ ...row, verification });
  }

  async health(principal: Principal, deploymentId: string) {
    this.authz.requirePermission(principal, "deployment.plan");
    const row = await this.requireDeployment(principal, deploymentId);
    const binding = await this.requireBinding(principal, row.bindingId);
    const candidate = selectRollbackCandidate(
      await this.deps.store.listVerifiedGood(this.scope(principal), binding.id),
      binding,
      row.id,
    );
    return healthView(row, binding, candidate);
  }

  async refreshHealth(principal: Principal, deploymentId: string) {
    this.authz.requirePermission(principal, "deployment.plan");
    const row = await this.requireDeployment(principal, deploymentId);
    const binding = await this.requireBinding(principal, row.bindingId);
    const live = await this.readLive(principal, binding);
    const liveDigest = await this.liveDigest(principal, binding, live.taskDefinitionArn);
    const decision = decideHealth({
      service: live,
      expectedTaskDefinitionArn: row.targetTaskDefinition,
      expectedImageDigest: row.targetImageDigest,
      ...(liveDigest ? { liveImageDigest: liveDigest } : {}),
      previous: row.healthStatus,
    });
    const observedAt = new Date(this.now()).toISOString();
    let current = row;
    if (healthChanged(row, decision)) {
      const updated = await this.deps.store.recordHealth(this.scope(principal), row.id, {
        healthStatus: decision.health,
        healthEvidence: decision.evidence,
        healthObservedAt: observedAt,
        ...(decision.ecsRolloutState ? { ecsRolloutState: decision.ecsRolloutState } : {}),
        ...(decision.ecsDeploymentStatus ? { ecsDeploymentStatus: decision.ecsDeploymentStatus } : {}),
      });
      if (updated) current = updated;
      await this.deps.store.appendEvent(this.scope(principal), row.id, row.bindingId, "HEALTH", observedAt, {
        health: decision.health,
        evidence: decision.evidence,
      });
      this.log("deployment.health.observed", principal, {
        deploymentId: row.id,
        bindingId: binding.id,
        environment: binding.environment,
        commitSha: row.commitSha,
        health: decision.health,
      });
    }
    const recovery = await this.observeAwsManaged(principal, binding, row, live);
    const candidate = selectRollbackCandidate(
      await this.deps.store.listVerifiedGood(this.scope(principal), binding.id),
      binding,
      current.id,
    );
    return { ...healthView(current, binding, candidate, live), ...(recovery ? { recovery: present(recovery) } : {}) };
  }

  async invalidateCandidate(principal: Principal, deploymentId: string, reason: string) {
    this.authz.requirePermission(principal, "deployment.rollback");
    const row = await this.requireDeployment(principal, deploymentId);
    if (!isVerifiedGood(row)) throw Errors.rollbackNotAvailable("Only a verified-good deployment can be invalidated");
    const now = new Date(this.now()).toISOString();
    const updated = await this.deps.store.invalidate(this.scope(principal), row.id, reason, now);
    if (!updated) throw Errors.notFound("Deployment not found");
    await this.deps.store.appendEvent(this.scope(principal), row.id, row.bindingId, "INVALIDATED", now, { reason });
    this.log("deployment.candidate.invalidated", principal, { deploymentId: row.id, bindingId: row.bindingId });
    return present(updated);
  }

  async rollbackPlan(principal: Principal, input: RollbackInput) {
    this.authz.requirePermission(principal, "deployment.plan");
    rejectCallerTarget(input);
    const source = await this.requireDeployment(principal, input.deploymentId);
    const binding = await this.requireBinding(principal, source.bindingId);
    assertRollbackSource(source, binding);
    const live = await this.readLive(principal, binding);
    if (awsManagedRollbackActive(live)) {
      throw Errors.recoveryInProgress("ECS is already rolling this service back");
    }
    const candidate = await this.resolveCandidate(principal, binding, source, input.rollbackTargetDeploymentId);
    await this.ensureArtifact(principal, binding, candidate, "plan");
    this.log("deployment.rollback.planned", principal, {
      deploymentId: source.id,
      bindingId: binding.id,
      environment: binding.environment,
      commitSha: source.commitSha,
      rollbackTargetDeploymentId: candidate.id,
    });
    return {
      status: DeploymentStatus.ROLLBACK_PLAN_CREATED,
      current: {
        deploymentId: source.id,
        commitSha: source.commitSha,
        taskDefinition: source.targetTaskDefinition,
        imageDigest: source.targetImageDigest,
        status: source.status,
        health: source.healthStatus,
      },
      rollbackTarget: {
        deploymentId: candidate.id,
        commitSha: candidate.commitSha,
        taskDefinition: candidate.targetTaskDefinition,
        imageDigest: candidate.targetImageDigest,
        verifiedGoodAt: candidate.verifiedGoodAt,
      },
      risk: { environment: binding.environment, riskLevel: "HIGH" as const, requiresApproval: true },
    };
  }

  async rollback(principal: Principal, input: RollbackInput, approvalId?: string) {
    this.authz.requirePermission(principal, "deployment.rollback");
    rejectCallerTarget(input);
    const source = await this.requireDeployment(principal, input.deploymentId);
    const binding = await this.requireBinding(principal, source.bindingId);
    if (!input.rollbackTargetDeploymentId) {
      const prior = await this.deps.store.findRecovery(this.scope(principal), source.id);
      if (prior) return present(prior);
    }
    const candidate = await this.resolveCandidate(principal, binding, source, input.rollbackTargetDeploymentId);
    const key = rollbackKey(principal.organizationId, binding.id, source.id, candidate.id);
    const existing = await this.deps.store.findByIdempotency(this.scope(principal), key);
    if (existing) return present(existing);
    assertRollbackSource(source, binding);
    const live = await this.readLive(principal, binding);
    if (awsManagedRollbackActive(live)) {
      throw Errors.recoveryInProgress("ECS is already rolling this service back");
    }
    if (!input.approval) throw Errors.conflict("Rollback approval does not match this deployment");
    const liveDigest = await this.liveDigest(principal, binding, live.taskDefinitionArn);
    assertRollbackApproval(input.approval, binding, source, candidate, live, liveDigest);
    if (!(await this.artifactAvailable(principal, binding, candidate))) {
      throw Errors.conflict("Rollback target is no longer a verified deployment artifact");
    }
    const nowIso = new Date(this.now()).toISOString();
    const inserted = await this.deps.store.insertDeployment(
      this.scope(principal),
      {
        id: randomUUID(),
        organizationId: principal.organizationId,
        bindingId: binding.id,
        actorId: principal.userId,
        operation: "ROLLBACK",
        provenance: "SUPER_MCP",
        sourceDeploymentId: source.id,
        environment: binding.environment,
        commitSha: candidate.commitSha,
        currentTaskDefinition: live.taskDefinitionArn ?? source.currentTaskDefinition,
        targetTaskDefinition: candidate.targetTaskDefinition,
        targetImageDigest: candidate.targetImageDigest,
        awsAccountId: binding.awsAccountId,
        awsRegion: binding.awsRegion,
        ecsClusterArn: binding.ecsClusterArn,
        ecsServiceArn: binding.ecsServiceArn,
        ...(approvalId ? { approvalId } : {}),
        idempotencyKey: key,
      },
      nowIso,
    );
    if (!inserted.created) return present(inserted.row);
    let recovery = inserted.row;
    const lockKey = lockIdentity(binding);
    const locked = await this.deps.store.acquireLock(this.scope(principal), lockKey, recovery.id, this.now(), LOCK_TTL_MS);
    if (!locked) {
      await this.move(principal, recovery, DeploymentStatus.APPROVED, DeploymentStatus.CONFLICT, {
        failureCode: "CONFLICT",
        failureReason: "A deployment is already in progress for this ECS service",
      });
      throw Errors.conflict("A deployment is already in progress for this ECS service", { deploymentId: recovery.id });
    }
    recovery = await this.move(principal, recovery, DeploymentStatus.APPROVED, DeploymentStatus.ROLLING_BACK, {
      startedAt: nowIso,
    });
    this.log("deployment.rollback.started", principal, {
      deploymentId: recovery.id,
      bindingId: binding.id,
      environment: binding.environment,
      commitSha: candidate.commitSha,
    });
    const inspection = {
      binding,
      commitSha: candidate.commitSha,
      taskDefinition: {
        taskDefinitionArn: candidate.targetTaskDefinition,
        family: binding.taskDefinitionFamily,
        revision: 0,
        status: "ACTIVE",
        containers: [],
      },
      imageDigest: candidate.targetImageDigest,
      service: live,
    };
    try {
      await this.mutate(principal, inspection);
    } catch (error) {
      const app = toAppError(error);
      if (!(await this.mutationMayHaveLanded(principal, inspection, app))) {
        await this.move(principal, recovery, DeploymentStatus.ROLLING_BACK, DeploymentStatus.FAILED, {
          failureCode: app.code,
          failureReason: app.message,
        });
        await this.deps.store.releaseLock(this.scope(principal), lockKey, recovery.id);
        throw app;
      }
    }
    const judged = await this.pollRecovery(principal, binding, candidate.targetTaskDefinition);
    if (judged.judgment === "ROLLED_BACK") {
      if (!(await this.artifactAvailable(principal, binding, candidate))) {
        await this.finishRecovery(principal, recovery, DeploymentStatus.RECOVERY_FAILED, judged, lockKey);
        throw Errors.recoveryFailed("Rollback artifact could not be verified", { deploymentId: recovery.id });
      }
      const done = await this.finishRecovery(principal, recovery, DeploymentStatus.ROLLED_BACK, judged, lockKey);
      this.log("deployment.rollback.completed", principal, { deploymentId: recovery.id, bindingId: binding.id });
      return present(done);
    }
    if (judged.judgment === "RECOVERY_FAILED") {
      const failedStatus = judged.service.taskDefinitionArn === candidate.targetTaskDefinition
        ? DeploymentStatus.RECOVERY_FAILED
        : DeploymentStatus.ROLLBACK_FAILED;
      await this.finishRecovery(principal, recovery, failedStatus, judged, lockKey);
      this.log("deployment.rollback.failed", principal, { deploymentId: recovery.id, bindingId: binding.id });
      if (failedStatus === DeploymentStatus.ROLLBACK_FAILED) {
        throw Errors.verificationFailed("ECS did not reach the verified-good task definition", {
          deploymentId: recovery.id,
          status: failedStatus,
        });
      }
      throw Errors.recoveryFailed("Rollback did not reach a verified steady state", { deploymentId: recovery.id });
    }
    const pending = await this.move(principal, recovery, DeploymentStatus.ROLLING_BACK, DeploymentStatus.ROLLBACK_PENDING_VERIFICATION, {
      verification: judged.verification,
      healthStatus: "RECOVERING",
      healthEvidence: judged.evidence,
      healthObservedAt: new Date(this.now()).toISOString(),
    });
    this.log("deployment.rollback.pending", principal, { deploymentId: recovery.id, bindingId: binding.id });
    return present(pending);
  }

  private async inspect(principal: Principal, input: PlanInput): Promise<Inspection> {
    const binding = await this.requireBinding(principal, input.bindingId);
    if (!binding.active) throw Errors.forbidden("Deployment binding is disabled");
    const commit = await this.deps.github.getCommit(
      principal,
      binding.githubConnectionId,
      binding.githubRepositoryFullName,
      input.commitSha,
    );
    if (commit.sha !== input.commitSha) throw Errors.conflict("Commit SHA was replaced");
    const checks = await this.deps.github.listChecks(
      principal,
      binding.githubConnectionId,
      binding.githubRepositoryFullName,
      input.commitSha,
    );
    assertChecksAcceptable(checks);
    let workflowConclusion: string | undefined;
    if (input.workflowRunId === undefined) {
      if (binding.environment === "production") {
        throw Errors.requiresInput("Production deployment requires the successful workflow run id");
      }
    } else {
      const run = await this.deps.github.getWorkflowRun(
        principal,
        binding.githubConnectionId,
        binding.githubRepositoryFullName,
        input.workflowRunId,
      );
      assertWorkflowAcceptable(run, input.commitSha);
      workflowConclusion = run.conclusion;
    }
    const scope = {
      partition: binding.ecsClusterArn.split(":")[1] ?? "aws",
      region: binding.awsRegion,
      accountId: binding.awsAccountId,
    };
    let identity: { family: string; revision: number };
    try {
      identity = taskDefinitionIdentity(input.taskDefinitionArn, scope);
    } catch (error) {
      if (error instanceof AppError && error.code === "NOT_FOUND") throw error;
      throw error;
    }
    if (identity.family !== binding.taskDefinitionFamily) {
      throw Errors.blocked("Task definition family does not match the deployment binding");
    }
    const taskDefinition = await this.deps.ecs.describeTaskDefinition(
      principal,
      binding.awsConnectionId,
      binding.awsAccountId,
      binding.awsRegion,
      input.taskDefinitionArn,
    );
    if (taskDefinition.taskDefinitionArn !== input.taskDefinitionArn) {
      throw Errors.conflict("AWS returned a different task definition");
    }
    if (taskDefinition.status !== "ACTIVE") throw Errors.blocked("Task definition is not ACTIVE");
    if (taskDefinition.family !== binding.taskDefinitionFamily) {
      throw Errors.blocked("Task definition family does not match the deployment binding");
    }
    const container = taskDefinition.containers.find((item) => item.name === binding.containerName);
    if (!container) throw Errors.blocked("Expected container is missing from the task definition");
    const repositoryName = ecrRepositoryName(binding.ecrRepositoryArn, scope);
    const image = requireImmutableImage(container.image, {
      accountId: binding.awsAccountId,
      region: binding.awsRegion,
      repositoryName,
      partition: scope.partition,
    });
    let registered: { imageDigest: string };
    try {
      registered = await this.deps.ecs.describeImage(
        principal,
        binding.awsConnectionId,
        binding.awsAccountId,
        binding.awsRegion,
        repositoryName,
        image.digest,
      );
    } catch (error) {
      if (toAppError(error).code === "NOT_FOUND") {
        throw Errors.blocked("ECR image digest is not registered in the bound repository");
      }
      throw error;
    }
    if (registered.imageDigest !== image.digest) throw Errors.blocked("ECR image digest does not match the task definition");
    const service = await this.deps.ecs.describeService(
      principal,
      binding.awsConnectionId,
      binding.awsAccountId,
      binding.awsRegion,
      binding.ecsClusterArn,
      binding.ecsServiceArn,
    );
    if (service.arn !== binding.ecsServiceArn) throw Errors.notFound("ECS service not found");
    return {
      binding,
      commitSha: input.commitSha,
      ...(input.workflowRunId !== undefined ? { workflowRunId: input.workflowRunId } : {}),
      ...(workflowConclusion ? { workflowConclusion } : {}),
      taskDefinition,
      imageDigest: image.digest,
      service,
    };
  }

  private async mutate(principal: Principal, inspection: Inspection): Promise<void> {
    this.log("deployment.aws.mutation", principal, {
      bindingId: inspection.binding.id,
      environment: inspection.binding.environment,
      commitSha: inspection.commitSha,
    });
    await this.deps.ecs.updateTaskDefinition(
      principal,
      inspection.binding.awsConnectionId,
      inspection.binding.awsAccountId,
      inspection.binding.awsRegion,
      {
        cluster: inspection.binding.ecsClusterArn,
        service: inspection.binding.ecsServiceArn,
        taskDefinition: inspection.taskDefinition.taskDefinitionArn,
      },
    );
  }

  private async mutationMayHaveLanded(principal: Principal, inspection: Inspection, error: AppError): Promise<boolean> {
    if (error.code === "RATE_LIMITED" || error.code === "SCOPE_REQUIRED" || error.code === "NOT_FOUND" || error.code === "FORBIDDEN") {
      return false;
    }
    try {
      const live = await this.deps.ecs.describeService(
        principal,
        inspection.binding.awsConnectionId,
        inspection.binding.awsAccountId,
        inspection.binding.awsRegion,
        inspection.binding.ecsClusterArn,
        inspection.binding.ecsServiceArn,
      );
      return live.taskDefinitionArn === inspection.taskDefinition.taskDefinitionArn;
    } catch {
      return false;
    }
  }

  private async poll(principal: Principal, inspection: Inspection) {
    this.log("deployment.verification.started", principal, { bindingId: inspection.binding.id, commitSha: inspection.commitSha });
    let last = verificationOf(inspection.service, inspection.taskDefinition.taskDefinitionArn);
    let lastService = inspection.service;
    for (let attempt = 0; attempt < this.verification.maxPolls; attempt += 1) {
      await this.verification.sleep(attempt === 0 ? this.verification.initialDelayMs : this.verification.intervalMs);
      let live: EcsServiceSnapshot;
      try {
        live = await this.readLive(principal, inspection.binding);
      } catch (error) {
        const app = toAppError(error);
        if (app.code === "RATE_LIMITED" || app.code === "PROVIDER_UNAVAILABLE") {
          return { judgment: "PENDING_VERIFICATION" as const, verification: last, service: lastService };
        }
        throw app;
      }
      lastService = live;
      last = verificationOf(live, inspection.taskDefinition.taskDefinitionArn);
      const judgment = judgeRollout(live, inspection.taskDefinition.taskDefinitionArn);
      if (judgment !== "PENDING_VERIFICATION") return { judgment, verification: last, service: live };
    }
    return { judgment: "PENDING_VERIFICATION" as const, verification: last, service: lastService };
  }

  private async pollRecovery(principal: Principal, binding: DeploymentBinding, targetArn: string) {
    let lastService = await this.readLive(principal, binding);
    let last = verificationOf(lastService, targetArn);
    for (let attempt = 0; attempt < this.verification.maxPolls; attempt += 1) {
      await this.verification.sleep(attempt === 0 ? this.verification.initialDelayMs : this.verification.intervalMs);
      try {
        lastService = await this.readLive(principal, binding);
      } catch (error) {
        const app = toAppError(error);
        if (app.code === "RATE_LIMITED" || app.code === "PROVIDER_UNAVAILABLE") {
          return { judgment: "ROLLBACK_PENDING_VERIFICATION" as const, verification: last, service: lastService, evidence: evidenceFor(lastService, targetArn, false, "RECOVERING") };
        }
        throw app;
      }
      const digestMatched = lastService.taskDefinitionArn === targetArn;
      last = verificationOf(lastService, targetArn);
      const judgment = judgeRecovery(lastService, targetArn, digestMatched);
      if (judgment !== "ROLLBACK_PENDING_VERIFICATION") {
        return { judgment, verification: last, service: lastService, evidence: evidenceFor(lastService, targetArn, digestMatched, judgment === "ROLLED_BACK" ? "RECOVERED" : "FAILED") };
      }
    }
    return {
      judgment: "ROLLBACK_PENDING_VERIFICATION" as const,
      verification: last,
      service: lastService,
      evidence: evidenceFor(lastService, targetArn, lastService.taskDefinitionArn === targetArn, "RECOVERING"),
    };
  }

  private async finishRecovery(
    principal: Principal,
    recovery: DeploymentRecord,
    to: DeploymentRecord["status"],
    judged: { verification: DeploymentRecord["verification"]; evidence: DeploymentRecord["healthEvidence"]; service: EcsServiceSnapshot },
    lockKey: string,
  ): Promise<DeploymentRecord> {
    const observedAt = new Date(this.now()).toISOString();
    const from = recovery.status === DeploymentStatus.ROLLING_BACK ? DeploymentStatus.ROLLING_BACK : recovery.status;
    const done = await this.move(principal, { ...recovery, status: from }, from, to, {
      ...(judged.verification ? { verification: judged.verification } : {}),
      healthStatus: to === DeploymentStatus.ROLLED_BACK ? "RECOVERED" : "FAILED",
      ...(to === DeploymentStatus.ROLLED_BACK ? { verifiedGoodAt: observedAt } : {}),
      ...(judged.evidence ? { healthEvidence: judged.evidence } : {}),
      healthObservedAt: observedAt,
      ...(to !== DeploymentStatus.ROLLED_BACK
        ? { failureCode: to, failureReason: "Rollback did not reach the verified-good task definition" }
        : {}),
    });
    await this.deps.store.releaseLock(this.scope(principal), lockKey, recovery.id);
    return done;
  }

  private async readLive(principal: Principal, binding: DeploymentBinding): Promise<EcsServiceSnapshot> {
    const service = await this.deps.ecs.describeService(
      principal,
      binding.awsConnectionId,
      binding.awsAccountId,
      binding.awsRegion,
      binding.ecsClusterArn,
      binding.ecsServiceArn,
    );
    if (service.arn !== binding.ecsServiceArn) throw Errors.notFound("ECS service not found");
    const serviceDeployments = await this.deps.ecs.listServiceDeployments(
      principal,
      binding.awsConnectionId,
      binding.awsAccountId,
      binding.awsRegion,
      binding.ecsClusterArn,
      binding.ecsServiceArn,
    );
    return { ...service, serviceDeployments };
  }

  private async liveDigest(principal: Principal, binding: DeploymentBinding, taskDefinitionArn: string | undefined): Promise<string | undefined> {
    if (!taskDefinitionArn) return undefined;
    try {
      const taskDefinition = await this.deps.ecs.describeTaskDefinition(
        principal,
        binding.awsConnectionId,
        binding.awsAccountId,
        binding.awsRegion,
        taskDefinitionArn,
      );
      const container = taskDefinition.containers.find((item) => item.name === binding.containerName);
      if (!container) return undefined;
      return requireImmutableImage(container.image, {
        accountId: binding.awsAccountId,
        region: binding.awsRegion,
        repositoryName: ecrRepositoryName(binding.ecrRepositoryArn, {
          partition: binding.ecsClusterArn.split(":")[1] ?? "aws",
          region: binding.awsRegion,
          accountId: binding.awsAccountId,
        }),
        partition: binding.ecsClusterArn.split(":")[1] ?? "aws",
      }).digest;
    } catch {
      return undefined;
    }
  }

  private async resolveCandidate(
    principal: Principal,
    binding: DeploymentBinding,
    source: DeploymentRecord,
    explicitId: string | undefined,
  ): Promise<DeploymentRecord> {
    if (explicitId) {
      const target = await this.deps.store.getDeployment(this.scope(principal), explicitId);
      if (!target || target.organizationId !== principal.organizationId) throw Errors.notFound("Deployment not found");
      if (target.bindingId !== binding.id) throw Errors.blocked("Rollback target belongs to another deployment binding");
      if (target.ecsServiceArn !== binding.ecsServiceArn) throw Errors.blocked("Rollback target belongs to another ECS service");
      if (target.awsAccountId !== binding.awsAccountId) throw Errors.blocked("Rollback target belongs to another AWS account");
      if (target.awsRegion !== binding.awsRegion) throw Errors.blocked("Rollback target belongs to another AWS region");
      if (!isVerifiedGood(target)) throw Errors.rollbackNotAvailable("Rollback target is not a verified-good deployment");
      return target;
    }
    const candidate = selectRollbackCandidate(
      await this.deps.store.listVerifiedGood(this.scope(principal), binding.id),
      binding,
      source.id,
    );
    if (!candidate) throw Errors.rollbackNotAvailable("No verified-good deployment is available for this service");
    return candidate;
  }

  private async artifactAvailable(principal: Principal, binding: DeploymentBinding, candidate: DeploymentRecord): Promise<boolean> {
    try {
      await this.ensureArtifact(principal, binding, candidate, "plan");
      return true;
    } catch (error) {
      if (toAppError(error).code === "ROLLBACK_NOT_AVAILABLE") return false;
      throw error;
    }
  }

  private async ensureArtifact(
    principal: Principal,
    binding: DeploymentBinding,
    candidate: DeploymentRecord,
    mode: "plan" | "execute",
  ): Promise<void> {
    const unavailable = (message: string) =>
      mode === "plan" ? Errors.rollbackNotAvailable(message) : Errors.conflict(message);
    let taskDefinition: TaskDefinitionSnapshot;
    try {
      taskDefinition = await this.deps.ecs.describeTaskDefinition(
        principal,
        binding.awsConnectionId,
        binding.awsAccountId,
        binding.awsRegion,
        candidate.targetTaskDefinition,
      );
    } catch (error) {
      if (toAppError(error).code === "NOT_FOUND") throw unavailable("Target task definition is not available");
      throw error;
    }
    if (taskDefinition.status !== "ACTIVE" || taskDefinition.taskDefinitionArn !== candidate.targetTaskDefinition) {
      throw unavailable("Target task definition is not the verified revision");
    }
    const container = taskDefinition.containers.find((item) => item.name === binding.containerName);
    if (!container) throw unavailable("Expected container is missing from the rollback task definition");
    let digest: string;
    try {
      digest = requireImmutableImage(container.image, {
        accountId: binding.awsAccountId,
        region: binding.awsRegion,
        repositoryName: ecrRepositoryName(binding.ecrRepositoryArn, {
          partition: binding.ecsClusterArn.split(":")[1] ?? "aws",
          region: binding.awsRegion,
          accountId: binding.awsAccountId,
        }),
        partition: binding.ecsClusterArn.split(":")[1] ?? "aws",
      }).digest;
    } catch {
      throw unavailable("Rollback target image is not an immutable digest");
    }
    if (digest !== candidate.targetImageDigest) throw unavailable("Rollback target image digest does not match the verified deployment");
    try {
      const image = await this.deps.ecs.describeImage(
        principal,
        binding.awsConnectionId,
        binding.awsAccountId,
        binding.awsRegion,
        ecrRepositoryName(binding.ecrRepositoryArn, {
          partition: binding.ecsClusterArn.split(":")[1] ?? "aws",
          region: binding.awsRegion,
          accountId: binding.awsAccountId,
        }),
        digest,
      );
      if (image.imageDigest !== digest) throw unavailable("Target image digest is unavailable");
    } catch (error) {
      if (toAppError(error).code === "NOT_FOUND") throw unavailable("Target image digest is unavailable");
      if (error instanceof AppError && error.code === "ROLLBACK_NOT_AVAILABLE") throw error;
      throw error;
    }
  }

  private async observeAwsManaged(
    principal: Principal,
    binding: DeploymentBinding,
    source: DeploymentRecord,
    live: EcsServiceSnapshot,
  ): Promise<DeploymentRecord | undefined> {
    const signals = live.serviceDeployments?.[0]?.status;
    const managed = signals === "ROLLBACK_REQUESTED" || signals === "ROLLBACK_IN_PROGRESS" || signals === "ROLLBACK_SUCCESSFUL" || signals === "ROLLBACK_FAILED";
    if (!managed) return undefined;
    const key = awsManagedKey(principal.organizationId, binding.id, source.id);
    const scope = this.scope(principal);
    let recovery = await this.deps.store.findByIdempotency(scope, key);
    const landed = live.taskDefinitionArn ?? source.currentTaskDefinition;
    const matched = (await this.deps.store.listVerifiedGood(scope, binding.id)).find(
      (row) =>
        row.id !== source.id &&
        row.ecsServiceArn === binding.ecsServiceArn &&
        row.awsAccountId === binding.awsAccountId &&
        row.targetTaskDefinition === landed &&
        isVerifiedGood(row),
    );
    const target = matched;
    if (!recovery) {
      const inserted = await this.deps.store.insertDeployment(
        scope,
        {
          id: randomUUID(),
          organizationId: principal.organizationId,
          bindingId: binding.id,
          actorId: principal.userId,
          operation: "ROLLBACK",
          provenance: "AWS_MANAGED",
          sourceDeploymentId: source.id,
          environment: binding.environment,
          commitSha: target?.commitSha ?? source.commitSha,
          currentTaskDefinition: source.targetTaskDefinition,
          targetTaskDefinition: target?.targetTaskDefinition ?? landed,
          targetImageDigest: target?.targetImageDigest ?? source.targetImageDigest,
          awsAccountId: binding.awsAccountId,
          awsRegion: binding.awsRegion,
          ecsClusterArn: binding.ecsClusterArn,
          ecsServiceArn: binding.ecsServiceArn,
          idempotencyKey: key,
        },
        new Date(this.now()).toISOString(),
      );
      recovery = inserted.row;
    }
    if (recovery.status !== DeploymentStatus.APPROVED && recovery.status !== DeploymentStatus.AWS_MANAGED_RECOVERY) {
      return recovery;
    }
    const inProgress = signals === "ROLLBACK_REQUESTED" || signals === "ROLLBACK_IN_PROGRESS";
    let next: DeploymentRecord["status"] = DeploymentStatus.AWS_MANAGED_RECOVERY;
    if (signals === "ROLLBACK_FAILED") next = DeploymentStatus.RECOVERY_FAILED;
    else if (signals === "ROLLBACK_SUCCESSFUL" && target && (await this.artifactAvailable(principal, binding, target))) {
      const steady = judgeRecovery(live, target.targetTaskDefinition, live.taskDefinitionArn === target.targetTaskDefinition);
      next = steady === "ROLLED_BACK" ? DeploymentStatus.AWS_MANAGED_ROLLED_BACK : DeploymentStatus.RECOVERY_FAILED;
    } else if (signals === "ROLLBACK_SUCCESSFUL") next = DeploymentStatus.RECOVERY_FAILED;
    if (recovery.status === next) return recovery;
    if (recovery.status === DeploymentStatus.APPROVED && next === DeploymentStatus.AWS_MANAGED_ROLLED_BACK) {
      recovery = await this.move(principal, recovery, DeploymentStatus.APPROVED, DeploymentStatus.AWS_MANAGED_RECOVERY, {});
    }
    const observedAt = new Date(this.now()).toISOString();
    const done = await this.move(principal, recovery, recovery.status, next, {
      healthStatus: next === DeploymentStatus.AWS_MANAGED_ROLLED_BACK ? "RECOVERED" : inProgress ? "RECOVERING" : "FAILED",
      ...(next === DeploymentStatus.AWS_MANAGED_ROLLED_BACK ? { verifiedGoodAt: observedAt } : {}),
      healthObservedAt: observedAt,
      ecsDeploymentStatus: signals,
      ...(next === DeploymentStatus.RECOVERY_FAILED
        ? { failureCode: "RECOVERY_FAILED", failureReason: "AWS-managed rollback did not finish on a verified-good task definition" }
        : {}),
    });
    this.log("deployment.aws.managed.rollback", principal, {
      deploymentId: source.id,
      bindingId: binding.id,
      environment: binding.environment,
      commitSha: source.commitSha,
      recoveryStatus: next,
    });
    return done;
  }

  private async requireDeployment(principal: Principal, deploymentId: string): Promise<DeploymentRecord> {
    const row = await this.deps.store.getDeployment(this.scope(principal), deploymentId);
    if (!row || row.organizationId !== principal.organizationId) throw Errors.notFound("Deployment not found");
    return row;
  }

  private async move(
    principal: Principal,
    row: DeploymentRecord,
    from: DeploymentRecord["status"],
    to: DeploymentRecord["status"],
    patch: Parameters<DeploymentStore["transition"]>[4],
  ): Promise<DeploymentRecord> {
    const now = new Date(this.now()).toISOString();
    const next = await this.deps.store.transition(this.scope(principal), row.id, from, to, patch, now);
    if (!next) throw Errors.conflict("Deployment state changed before it could be updated", { deploymentId: row.id });
    await this.deps.store.appendEvent(this.scope(principal), row.id, row.bindingId, to, now);
    return next;
  }

  private async requireBinding(principal: Principal, bindingId: string): Promise<DeploymentBinding> {
    const binding = await this.deps.store.getBinding(this.scope(principal), bindingId);
    if (!binding || binding.organizationId !== principal.organizationId) {
      throw Errors.notFound("Deployment binding not found");
    }
    return binding;
  }

  private scope(principal: Principal): StoreScope {
    return { organizationId: principal.organizationId, userId: principal.userId };
  }

  private log(event: string, principal: Principal, fields: Record<string, unknown>): void {
    this.deps.logger?.info(event, {
      organizationId: principal.organizationId,
      provider: "aws",
      ...fields,
    });
  }
}

function one<T extends { name: string; arn: string }>(items: readonly T[], query: string, label: string): T {
  rejectProviderUrl(query, label);
  if (query.startsWith("arn:")) {
    const hits = items.filter((item) => item.arn === query);
    if (hits.length > 1) throw Errors.requiresInput(`Multiple ${label} resources match`, { candidates: hits.map((item) => item.arn) });
    if (!hits[0]) throw Errors.notFound(`${label} not found`);
    return hits[0];
  }
  const hits = items.filter((item) => item.name === query);
  if (hits.length > 1) throw Errors.requiresInput(`Multiple ${label} resources match`, { candidates: hits.map((item) => item.arn) });
  if (!hits[0]) throw Errors.notFound(`${label} not found`);
  return hits[0];
}

function assertApproval(input: ExecuteInput, inspection: Inspection): void {
  const approved = input.approval;
  const binding = inspection.binding;
  const liveTask = inspection.service.taskDefinitionArn ?? "";
  const checks: Array<[boolean, string]> = [
    [approved.bindingId !== binding.id, "binding"],
    [approved.commitSha !== input.commitSha, "commit"],
    [approved.targetTaskDefinitionArn !== input.taskDefinitionArn, "taskDefinition"],
    [(approved.workflowRunId ?? 0) !== (input.workflowRunId ?? 0), "workflow"],
    [approved.awsAccountId !== binding.awsAccountId, "account"],
    [approved.awsRegion !== binding.awsRegion, "region"],
    [approved.ecsClusterArn !== binding.ecsClusterArn, "cluster"],
    [approved.ecsServiceArn !== binding.ecsServiceArn, "service"],
    [approved.environment !== binding.environment, "environment"],
    [approved.risk !== "HIGH", "risk"],
    [approved.targetImageDigest !== inspection.imageDigest, "image"],
    [approved.currentTaskDefinitionArn !== liveTask, "currentTaskDefinition"],
  ];
  const mismatched = checks.filter(([failed]) => failed).map(([, field]) => field);
  if (mismatched.length > 0) {
    throw Errors.conflict("Approval does not match this deployment", { fields: mismatched });
  }
}

function requestKey(organizationId: string, bindingId: string, commitSha: string, taskDefinitionArn: string, environment: string): string {
  return createHash("sha256").update([organizationId, bindingId, commitSha, taskDefinitionArn, environment].join("\n")).digest("hex");
}

const CALLER_TARGET_FIELDS = [
  "taskDefinitionArn",
  "accountId",
  "roleArn",
  "region",
  "cluster",
  "service",
  "healthUrl",
  "healthEndpoint",
] as const;

function rejectCallerTarget(input: RollbackInput): void {
  const fields = CALLER_TARGET_FIELDS.filter((field) => input[field] !== undefined);
  if (fields.length > 0) {
    throw Errors.blocked("Rollback target must be a verified deployment, not a caller-supplied resource", { fields });
  }
}

const IN_FLIGHT = new Set<DeploymentRecord["status"]>([
  "EXECUTING",
  "PENDING_VERIFICATION",
  "ROLLING_BACK",
  "ROLLBACK_PENDING_VERIFICATION",
  "AWS_MANAGED_RECOVERY",
]);

function assertRollbackSource(source: DeploymentRecord, binding: DeploymentBinding): void {
  if (
    source.awsAccountId !== binding.awsAccountId ||
    source.awsRegion !== binding.awsRegion ||
    source.ecsClusterArn !== binding.ecsClusterArn ||
    source.ecsServiceArn !== binding.ecsServiceArn
  ) {
    throw Errors.conflict("Deployment binding changed since this deployment was recorded");
  }
  if (!binding.active) throw Errors.conflict("Deployment binding changed since this deployment was recorded");
  if (IN_FLIGHT.has(source.status)) throw Errors.conflict("A deployment is already in progress for this ECS service");
  const failed =
    source.status === "VERIFICATION_FAILED" ||
    source.status === "FAILED" ||
    source.status === "ROLLBACK_FAILED" ||
    source.status === "RECOVERY_FAILED" ||
    source.healthStatus === "FAILED" ||
    source.healthStatus === "DEGRADED";
  if (!failed) throw Errors.rollbackNotAvailable("This deployment is not eligible for rollback");
}

function assertRollbackApproval(
  approved: RollbackApproval,
  binding: DeploymentBinding,
  source: DeploymentRecord,
  candidate: DeploymentRecord,
  live: EcsServiceSnapshot,
  liveDigest: string | undefined,
): void {
  const checks: Array<[boolean, string]> = [
    [approved.failedDeploymentId !== source.id, "failedDeployment"],
    [approved.rollbackTargetDeploymentId !== candidate.id, "rollbackTarget"],
    [approved.bindingId !== binding.id, "binding"],
    [approved.currentTaskDefinitionArn !== (live.taskDefinitionArn ?? ""), "currentTaskDefinition"],
    [approved.rollbackTaskDefinitionArn !== candidate.targetTaskDefinition, "taskDefinition"],
    [approved.currentImageDigest !== (liveDigest ?? ""), "currentImage"],
    [approved.rollbackImageDigest !== candidate.targetImageDigest, "image"],
    [approved.awsAccountId !== binding.awsAccountId, "account"],
    [approved.awsRegion !== binding.awsRegion, "region"],
    [approved.ecsClusterArn !== binding.ecsClusterArn, "cluster"],
    [approved.ecsServiceArn !== binding.ecsServiceArn, "service"],
    [approved.environment !== binding.environment, "environment"],
    [approved.risk !== "HIGH", "risk"],
  ];
  const mismatched = checks.filter(([failed]) => failed).map(([, field]) => field);
  if (mismatched.length > 0) {
    throw Errors.conflict("Rollback approval does not match this deployment", {
      fields: mismatched,
      rollbackTarget: approved.rollbackTargetDeploymentId,
      candidate: candidate.id,
    });
  }
}

function rollbackKey(organizationId: string, bindingId: string, failedId: string, targetId: string): string {
  return createHash("sha256").update([organizationId, bindingId, failedId, targetId, "ROLLBACK"].join("\n")).digest("hex");
}

function awsManagedKey(organizationId: string, bindingId: string, failedId: string): string {
  return createHash("sha256").update([organizationId, bindingId, failedId, "AWS_MANAGED"].join("\n")).digest("hex");
}

function healthChanged(
  row: DeploymentRecord,
  decision: { health: HealthStatus; evidence: DeploymentRecord["healthEvidence"]; ecsDeploymentStatus?: string },
): boolean {
  return (
    row.healthStatus !== decision.health ||
    row.ecsDeploymentStatus !== decision.ecsDeploymentStatus ||
    JSON.stringify(row.healthEvidence ?? null) !== JSON.stringify(decision.evidence ?? null)
  );
}

function evidenceFor(
  service: EcsServiceSnapshot,
  targetArn: string,
  digestMatched: boolean,
  previous: HealthStatus,
): NonNullable<DeploymentRecord["healthEvidence"]> {
  const marker = `sha256:${"a".repeat(64)}`;
  return decideHealth({
    service,
    expectedTaskDefinitionArn: targetArn,
    expectedImageDigest: marker,
    ...(digestMatched ? { liveImageDigest: marker } : {}),
    previous,
  }).evidence;
}

function healthView(
  row: DeploymentRecord,
  binding: DeploymentBinding,
  candidate: DeploymentRecord | undefined,
  live?: EcsServiceSnapshot,
) {
  const awsManaged = row.healthEvidence?.awsManagedRollback === "IN_PROGRESS" || awsManagedRollbackActive(live ?? { name: "", arn: binding.ecsServiceArn, deployments: [] });
  const eligible =
    binding.active &&
    !awsManaged &&
    Boolean(candidate) &&
    (row.status === "VERIFICATION_FAILED" || row.status === "FAILED" || row.status === "ROLLBACK_FAILED" || row.status === "RECOVERY_FAILED" || row.healthStatus === "FAILED" || row.healthStatus === "DEGRADED");
  return {
    deploymentId: row.id,
    status: row.status,
    healthStatus: row.healthStatus,
    ecsDeploymentState: row.ecsDeploymentStatus ?? row.healthEvidence?.deploymentState ?? "UNKNOWN",
    ...(row.ecsRolloutState || row.healthEvidence?.rolloutState
      ? { rolloutState: row.ecsRolloutState ?? row.healthEvidence?.rolloutState }
      : {}),
    ...(row.healthEvidence?.rolloutStateReason ? { rolloutReason: row.healthEvidence.rolloutStateReason } : {}),
    ...(row.healthEvidence?.desiredCount !== undefined ? { desiredCount: row.healthEvidence.desiredCount } : {}),
    ...(row.healthEvidence?.runningCount !== undefined ? { runningCount: row.healthEvidence.runningCount } : {}),
    ...(row.healthEvidence?.pendingCount !== undefined ? { pendingCount: row.healthEvidence.pendingCount } : {}),
    targetTaskDefinition: row.targetTaskDefinition,
    currentTaskDefinition: live?.taskDefinitionArn ?? row.currentTaskDefinition,
    targetImageDigest: row.targetImageDigest,
    ...(row.healthEvidence?.imageDigestMatched ? { currentImageDigest: row.targetImageDigest } : {}),
    ...(row.healthEvidence?.circuitBreaker ? { circuitBreaker: row.healthEvidence.circuitBreaker } : {}),
    ...(row.failureReason ? { failureReason: row.failureReason } : {}),
    ...(row.healthObservedAt || row.verifiedGoodAt ? { verificationTimestamp: row.healthObservedAt ?? row.verifiedGoodAt } : {}),
    rollbackEligibility: {
      eligible,
      ...(candidate && eligible ? { rollbackTargetDeploymentId: candidate.id } : {}),
    },
    ...(row.healthEvidence ? { evidence: row.healthEvidence } : {}),
  };
}

function lockIdentity(binding: DeploymentBinding): string {
  return [binding.organizationId, binding.awsConnectionId, binding.awsRegion, binding.ecsClusterArn, binding.ecsServiceArn].join("\n");
}

function currentState(service: EcsServiceSnapshot) {
  const primary = service.deployments[0];
  return {
    ...(service.taskDefinitionArn ? { taskDefinition: service.taskDefinitionArn } : {}),
    ...(service.desiredCount !== undefined ? { desiredCount: service.desiredCount } : {}),
    ...(service.runningCount !== undefined ? { runningCount: service.runningCount } : {}),
    ...(service.pendingCount !== undefined ? { pendingCount: service.pendingCount } : {}),
    ...(primary?.rolloutState ? { rollout: primary.rolloutState } : {}),
    ...(service.circuitBreaker ? { circuitBreaker: service.circuitBreaker } : {}),
  };
}

function publicBinding(binding: DeploymentBinding) {
  return {
    bindingId: binding.id,
    environment: binding.environment,
    repository: binding.githubRepositoryFullName,
    awsAccountId: binding.awsAccountId,
    region: binding.awsRegion,
    ecsCluster: binding.ecsClusterArn,
    ecsService: binding.ecsServiceArn,
  };
}

export function present(row: DeploymentRecord) {
  return {
    status: row.status,
    deploymentId: row.id,
    bindingId: row.bindingId,
    environment: row.environment,
    commitSha: row.commitSha,
    taskDefinition: row.targetTaskDefinition,
    imageDigest: row.targetImageDigest,
    awsAccountId: row.awsAccountId,
    region: row.awsRegion,
    ecsCluster: row.ecsClusterArn,
    ecsService: row.ecsServiceArn,
    ...(row.verification ? { verification: row.verification } : {}),
    ...(row.failureCode ? { failureCode: row.failureCode } : {}),
    operation: row.operation,
    healthStatus: row.healthStatus,
    ...(row.sourceDeploymentId ? { sourceDeploymentId: row.sourceDeploymentId } : {}),
    ...(row.provenance ? { provenance: row.provenance } : {}),
    ...(row.verifiedGoodAt ? { verifiedGoodAt: row.verifiedGoodAt } : {}),
  };
}
