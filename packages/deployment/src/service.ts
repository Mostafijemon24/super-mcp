import { createHash, randomUUID } from "node:crypto";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import { rejectProviderUrl } from "@super-mcp/cloud";
import { AppError, Errors, Logger, toAppError } from "@super-mcp/core";
import { resolveRegion } from "@super-mcp/aws";
import { assertArnScope, ecrRepositoryName, taskDefinitionIdentity } from "./arn.js";
import { assertChecksAcceptable, assertWorkflowAcceptable } from "./checks.js";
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
      const done = await this.move(principal, deployment, DeploymentStatus.EXECUTING, DeploymentStatus.DEPLOYED, {
        verification: judged.verification,
      });
      await this.deps.store.releaseLock(this.scope(principal), lockKey, deployment.id);
      this.log("deployment.completed", principal, { deploymentId: deployment.id, bindingId: inspection.binding.id });
      return present(done);
    }
    if (judged.judgment === "VERIFICATION_FAILED") {
      await this.move(principal, deployment, DeploymentStatus.EXECUTING, DeploymentStatus.VERIFICATION_FAILED, {
        verification: judged.verification,
        failureCode: "VERIFICATION_FAILED",
        failureReason: "ECS did not reach the approved task definition",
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
    for (let attempt = 0; attempt < this.verification.maxPolls; attempt += 1) {
      await this.verification.sleep(attempt === 0 ? this.verification.initialDelayMs : this.verification.intervalMs);
      let live: EcsServiceSnapshot;
      try {
        live = await this.deps.ecs.describeService(
          principal,
          inspection.binding.awsConnectionId,
          inspection.binding.awsAccountId,
          inspection.binding.awsRegion,
          inspection.binding.ecsClusterArn,
          inspection.binding.ecsServiceArn,
        );
      } catch (error) {
        const app = toAppError(error);
        if (app.code === "RATE_LIMITED" || app.code === "PROVIDER_UNAVAILABLE") {
          return { judgment: "PENDING_VERIFICATION" as const, verification: last };
        }
        throw app;
      }
      last = verificationOf(live, inspection.taskDefinition.taskDefinitionArn);
      const judgment = judgeRollout(live, inspection.taskDefinition.taskDefinitionArn);
      if (judgment !== "PENDING_VERIFICATION") return { judgment, verification: last };
    }
    return { judgment: "PENDING_VERIFICATION" as const, verification: last };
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
  };
}
