import { beforeEach, describe, expect, it } from "vitest";
import type { Principal, Role } from "@super-mcp/authorization";
import { ConnectionStatus, Errors, Logger } from "@super-mcp/core";
import { InMemoryConnectionStore, type Connection } from "@super-mcp/connections";
import { ProviderRegistry, ToolExecutor, ToolRegistry, type ConnectionChecker } from "@super-mcp/registry";
import { awsProvider, AWS_PROVIDER_ID, AWS_SCOPES } from "@super-mcp/aws";
import { DeploymentService, MemoryDeploymentStore, createDeploymentTools } from "./index.js";
import type { EcsDeploymentPort, GitHubDeploymentPort } from "./ports.js";
import type { DeploymentBinding, EcsServiceSnapshot, RollbackApproval, TaskDefinitionSnapshot } from "./types.js";

const ORG_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const GH = "11111111-1111-1111-1111-111111111111";
const AWS = "22222222-2222-2222-2222-222222222222";
const ACCOUNT = "123456789012";
const REGION = "us-east-1";
const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const SHA3 = "c".repeat(40);
const SHA4 = "d".repeat(40);
const CLUSTER = `arn:aws:ecs:${REGION}:${ACCOUNT}:cluster/web`;
const SERVICE = `arn:aws:ecs:${REGION}:${ACCOUNT}:service/web/api`;
const ECR = `arn:aws:ecr:${REGION}:${ACCOUNT}:repository/api`;
const TD1 = `arn:aws:ecs:${REGION}:${ACCOUNT}:task-definition/api:1`;
const TD2 = `arn:aws:ecs:${REGION}:${ACCOUNT}:task-definition/api:2`;
const TD3 = `arn:aws:ecs:${REGION}:${ACCOUNT}:task-definition/api:3`;
const TD4 = `arn:aws:ecs:${REGION}:${ACCOUNT}:task-definition/api:4`;
const SECRET = "IQoJb3JpZ2luX2VjEsessionSECRET";
const TOKEN = "cfat_0123456789abcdefTOKEN";

function digestFor(revision: string): string {
  return `sha256:${revision.padStart(2, "0").repeat(32).slice(0, 64)}`;
}
function imageFor(arn: string): string {
  return `${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/api@${digestFor(arn.split(":").at(-1) ?? "1")}`;
}

class FakeGitHub implements GitHubDeploymentPort {
  readonly commits = new Set([`acme/widgets@${SHA}`, `acme/widgets@${SHA2}`, `acme/widgets@${SHA3}`, `acme/widgets@${SHA4}`]);
  async resolveRepository(principal: Principal, connectionId: string) {
    if (principal.organizationId !== ORG_A || connectionId !== GH) throw Errors.notFound("GitHub connection not found");
    return { installationId: "42", repositoryId: "100", fullName: "acme/widgets" };
  }
  async getCommit(_p: Principal, _c: string, fullName: string, sha: string) {
    if (!this.commits.has(`${fullName}@${sha}`)) throw Errors.notFound("Commit not found");
    return { sha };
  }
  async listChecks() {
    return [{ name: "ci", status: "completed", conclusion: "success" }];
  }
  async getWorkflowRun() {
    throw Errors.notFound("Workflow run not found");
  }
}

type Mode = "steady" | "failed" | "stale" | "progress" | "unhealthy" | "throttle" | "denied" | "missing-service" | "missing-task" | "missing-image";

class FakeEcs implements EcsDeploymentPort {
  updateCalls = 0;
  describeCalls = 0;
  updates: { taskDefinition: string }[] = [];
  mode: Mode = "steady";
  hold: Promise<void> | undefined;
  serviceState: EcsServiceSnapshot = steady(TD1);
  async describeAccount(principal: Principal, connectionId: string) {
    if (principal.organizationId !== ORG_A || connectionId !== AWS) throw Errors.notFound("AWS connection not found");
    return { accountId: ACCOUNT, partition: "aws", regions: [REGION] };
  }
  async listClusters() {
    return [{ name: "web", arn: CLUSTER }];
  }
  async listServices() {
    return [{ ...this.serviceState, deployments: [] }];
  }
  async listRepositories() {
    return [{ name: "api", arn: ECR }];
  }
  async describeTaskDefinition(_p: Principal, _c: string, _a: string, _r: string, arn: string) {
    if (this.mode === "missing-task") throw Errors.notFound("ECS task definition not found");
    return taskDef(arn);
  }
  async describeImage(_p: Principal, _c: string, _a: string, _r: string, _repo: string, imageDigest: string) {
    if (this.mode === "missing-image") throw Errors.notFound("ECR image not found");
    return { imageDigest };
  }
  async describeService() {
    this.describeCalls += 1;
    if (this.mode === "missing-service") throw Errors.notFound("ECS service not found");
    return this.serviceState;
  }
  async listServiceDeployments() {
    return this.serviceState.serviceDeployments ?? [];
  }
  async updateTaskDefinition(_p: Principal, _c: string, _a: string, _r: string, input: { cluster: string; service: string; taskDefinition: string }) {
    this.updateCalls += 1;
    this.updates.push({ taskDefinition: input.taskDefinition });
    if (this.hold) await this.hold;
    if (this.mode === "throttle") throw Errors.rateLimited("AWS throttled the request");
    if (this.mode === "denied") throw Errors.scopeRequired([], "AWS denied this operation");
    if (this.mode === "stale") return { requestId: SECRET };
    if (this.mode === "failed") {
      this.serviceState = { ...steady(input.taskDefinition), deployments: [{ taskDefinition: input.taskDefinition, rolloutState: "FAILED", rolloutStateReason: "circuit breaker" }] };
    } else if (this.mode === "progress") {
      this.serviceState = { ...steady(input.taskDefinition), runningCount: 1, deployments: [{ taskDefinition: input.taskDefinition, rolloutState: "IN_PROGRESS" }] };
    } else if (this.mode === "unhealthy") {
      this.serviceState = { ...steady(input.taskDefinition), runningCount: 0, deployments: [{ taskDefinition: input.taskDefinition, rolloutState: "COMPLETED" }] };
    } else if (this.mode === "steady") {
      this.serviceState = steady(input.taskDefinition);
    }
    return { requestId: "req-ecs" };
  }
}

function steady(taskDefinitionArn: string): EcsServiceSnapshot {
  return {
    name: "api",
    arn: SERVICE,
    taskDefinitionArn,
    desiredCount: 2,
    runningCount: 2,
    pendingCount: 0,
    status: "ACTIVE",
    deployments: [{ taskDefinition: taskDefinitionArn, rolloutState: "COMPLETED" }],
    circuitBreaker: { enable: true, rollback: true },
  };
}

function taskDef(arn: string): TaskDefinitionSnapshot {
  return {
    taskDefinitionArn: arn,
    family: "api",
    revision: Number(arn.split(":").at(-1)),
    status: "ACTIVE",
    containers: [{ name: "api", image: imageFor(arn) }],
  };
}

class StoreChecker implements ConnectionChecker {
  constructor(private readonly store: InMemoryConnectionStore) {}
  async check(organizationId: string, providerId: string) {
    const conns = (await this.store.listByProvider(organizationId, providerId)).filter((c) => c.status === ConnectionStatus.CONNECTED);
    const scopes = new Set<string>();
    for (const conn of conns) for (const scope of conn.scopes) scopes.add(scope);
    return { connected: conns.length > 0, scopes: [...scopes] };
  }
}

function principal(org: string, role: Role = "MANAGER"): Principal {
  return { userId: "99999999-9999-9999-9999-999999999999", organizationId: org, role };
}
function ctx(p: Principal, approved = false) {
  return { principal: p, requestId: "req-1", executionId: "exec-1", ...(approved ? { approval: { approved: true, approvedBy: "approver-1" } } : {}) };
}

describe("Phase 15 deployment recovery", () => {
  const logs: string[] = [];
    let ecs: FakeEcs;
  let executor: ToolExecutor;
  let store: MemoryDeploymentStore;
  let clock = 1_700_000_000_000;

  beforeEach(async () => {
    clock = 1_700_000_000_000;
    logs.length = 0;
    ecs = new FakeEcs();
    store = new MemoryDeploymentStore();
    const connections = new InMemoryConnectionStore();
    const scopes = [AWS_SCOPES.ECS_READ, AWS_SCOPES.ECR_READ, AWS_SCOPES.ACCOUNTS_READ];
    for (const org of [ORG_A, ORG_B]) {
      const connection: Connection = {
        id: org === ORG_A ? AWS : "44444444-4444-4444-4444-444444444444",
        organizationId: org,
        userId: "99999999-9999-9999-9999-999999999999",
        providerId: AWS_PROVIDER_ID,
        status: ConnectionStatus.CONNECTED,
        scopes,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      await connections.create(connection);
    }
    const registry = new ToolRegistry();
    const providers = new ProviderRegistry();
    providers.register(awsProvider);
    const service = new DeploymentService({
      store,
      github: new FakeGitHub(),
      ecs,
      logger: new Logger({ sink: (line) => logs.push(line) }),
      now: () => {
        clock += 1000;
        return clock;
      },
      verification: { initialDelayMs: 0, intervalMs: 0, maxPolls: 2, sleep: async () => undefined },
    });
    for (const tool of createDeploymentTools(service)) registry.registerTool(tool);
    executor = new ToolExecutor({ registry, providers, connections: new StoreChecker(connections), auditor: { async record() { return undefined; } } });
  });

  async function bind(name = "web") {
    return (await executor.execute("deployment.binding.create", {
      name,
      environment: "staging",
      githubConnectionId: GH,
      repository: "acme/widgets",
      awsConnectionId: AWS,
      region: REGION,
      cluster: "web",
      service: "api",
      ecrRepository: "api",
      taskDefinitionFamily: "api",
      containerName: "api",
    }, ctx(principal(ORG_A)))).output as DeploymentBinding;
  }

  async function deploy(binding: DeploymentBinding, taskDefinitionArn: string, commitSha: string) {
    const current = ecs.serviceState.taskDefinitionArn ?? TD1;
    const output = (await executor.execute("deployment.execute", {
      bindingId: binding.id,
      commitSha,
      taskDefinitionArn,
      approval: {
        bindingId: binding.id,
        commitSha,
        awsAccountId: ACCOUNT,
        awsRegion: REGION,
        ecsClusterArn: CLUSTER,
        ecsServiceArn: SERVICE,
        currentTaskDefinitionArn: current,
        targetTaskDefinitionArn: taskDefinitionArn,
        targetImageDigest: digestFor(taskDefinitionArn.split(":").at(-1) ?? "1"),
        environment: "staging",
        risk: "HIGH",
      },
    }, ctx(principal(ORG_A), true))).output as { deploymentId: string; status: string };
    return output;
  }

  async function history(name = "web") {
    const binding = await bind(name);
    const goodA = await deploy(binding, TD2, SHA);
    const goodB = await deploy(binding, TD3, SHA2);
    ecs.mode = "failed";
    let failedId = "";
    try {
      await deploy(binding, TD4, SHA3);
    } catch (error) {
      const app = error as { code?: string; details?: { deploymentId?: string } };
      if (app.code !== "VERIFICATION_FAILED" || !app.details?.deploymentId) throw error;
      failedId = app.details.deploymentId;
    }
    const failed = await store.getDeployment({ organizationId: ORG_A, userId: principal(ORG_A).userId }, failedId);
    if (!failed) throw new Error("failed deployment was not recorded");
    ecs.mode = "steady";
    ecs.serviceState = steady(TD4);
    return { binding, goodA, goodB, failed };
  }

  function approval(binding: DeploymentBinding, failedId: string, targetId: string, targetArn: string, patch: Partial<RollbackApproval> = {}): RollbackApproval {
    const current = ecs.serviceState.taskDefinitionArn ?? TD4;
    return {
      failedDeploymentId: failedId,
      rollbackTargetDeploymentId: targetId,
      bindingId: binding.id,
      currentTaskDefinitionArn: current,
      rollbackTaskDefinitionArn: targetArn,
      currentImageDigest: digestFor(current.split(":").at(-1) ?? "1"),
      rollbackImageDigest: digestFor(targetArn.split(":").at(-1) ?? "1"),
      awsAccountId: ACCOUNT,
      awsRegion: REGION,
      ecsClusterArn: CLUSTER,
      ecsServiceArn: SERVICE,
      environment: "staging",
      risk: "HIGH",
      ...patch,
    };
  }

  it("rolls back only to the latest verified-good deployment and keeps the failure", async () => {
    const { binding, goodB, failed } = await history();
    const before = ecs.updateCalls;
    const plan = (await executor.execute("deployment.rollback.plan", { deploymentId: failed.id }, ctx(principal(ORG_A)))).output as {
      status: string;
      rollbackTarget: { deploymentId: string; taskDefinition: string };
      risk: { requiresApproval: boolean };
    };
    expect(plan.status).toBe("ROLLBACK_PLAN_CREATED");
    expect(plan.rollbackTarget.deploymentId).toBe(goodB.deploymentId);
    expect(plan.rollbackTarget.taskDefinition).toBe(TD3);
    expect(plan.risk.requiresApproval).toBe(true);
    expect(ecs.updateCalls).toBe(before);
    const rolled = (await executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A), true))).output as { status: string; deploymentId: string; sourceDeploymentId: string; provenance: string };
    expect(rolled.status).toBe("ROLLED_BACK");
    expect(rolled.deploymentId).not.toBe(failed.id);
    expect(rolled.sourceDeploymentId).toBe(failed.id);
    expect(rolled.provenance).toBe("SUPER_MCP");
    expect(failed.status).toBe("VERIFICATION_FAILED");
    expect(ecs.updates.at(-1)?.taskDefinition).toBe(TD3);
    const updates = ecs.updateCalls;
    const again = (await executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A), true))).output as { deploymentId: string };
    expect(again.deploymentId).toBe(rolled.deploymentId);
    expect(ecs.updateCalls).toBe(updates);
    expect(JSON.stringify(rolled) + logs.join("\n")).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  it("rejects unapproved, cross-tenant, arbitrary, and ineligible rollback targets", async () => {
    const { binding, goodA, goodB, failed } = await history();
    const calls = ecs.describeCalls;
    await expect(executor.execute("deployment.health", { deploymentId: failed.id }, ctx(principal(ORG_B)))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_B), true))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(ecs.describeCalls).toBe(calls);
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id, taskDefinitionArn: TD2 }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id, rollbackTargetDeploymentId: failed.id }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "ROLLBACK_NOT_AVAILABLE" });
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A, "OPERATOR"), true))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await executor.execute("deployment.candidate.invalidate", { deploymentId: goodB.deploymentId, reason: "image withdrawn" }, ctx(principal(ORG_A)));
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id, rollbackTargetDeploymentId: goodB.deploymentId }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "ROLLBACK_NOT_AVAILABLE" });
    const fallback = (await executor.execute("deployment.rollback.plan", { deploymentId: failed.id }, ctx(principal(ORG_A)))).output as { rollbackTarget: { deploymentId: string } };
    expect(fallback.rollbackTarget.deploymentId).toBe(goodA.deploymentId);
    const other = await bind("other");
    const otherGood = await deploy(other, TD2, SHA4);
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id, rollbackTargetDeploymentId: otherGood.deploymentId }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "BLOCKED" });
    const foreign = await store.insertDeployment({ organizationId: ORG_A, userId: principal(ORG_A).userId }, {
      id: "55555555-5555-5555-5555-555555555555",
      organizationId: ORG_A,
      bindingId: binding.id,
      actorId: principal(ORG_A).userId,
      environment: "staging",
      commitSha: SHA,
      currentTaskDefinition: TD1,
      targetTaskDefinition: TD2,
      targetImageDigest: digestFor("2"),
      awsAccountId: "210987654321",
      awsRegion: REGION,
      ecsClusterArn: CLUSTER,
      ecsServiceArn: SERVICE,
      idempotencyKey: "foreign-account",
    }, "2026-03-01T00:00:00.000Z");
    await store.transition({ organizationId: ORG_A, userId: principal(ORG_A).userId }, foreign.row.id, "APPROVED", "EXECUTING", {}, "2026-03-01T00:00:01.000Z");
    await store.transition({ organizationId: ORG_A, userId: principal(ORG_A).userId }, foreign.row.id, "EXECUTING", "DEPLOYED", { verifiedGoodAt: "2026-03-01T00:00:02.000Z", healthStatus: "HEALTHY" }, "2026-03-01T00:00:02.000Z");
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id, rollbackTargetDeploymentId: foreign.row.id }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "BLOCKED" });
  });

  it("rejects stale approval, binding changes, and a second in-flight deployment", async () => {
    const { binding, goodA, goodB, failed } = await history();
    ecs.serviceState = steady(TD2);
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3, { currentTaskDefinitionArn: TD4 }),
    }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "CONFLICT" });
    ecs.serviceState = steady(TD4);
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      rollbackTargetDeploymentId: goodA.deploymentId,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "CONFLICT" });
    await executor.execute("deployment.binding.disable", { bindingId: binding.id }, ctx(principal(ORG_A)));
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("does not mutate when AWS is already rolling back, and records the AWS result separately", async () => {
    const { goodB, failed } = await history();
    ecs.serviceState = {
      ...steady(TD4),
      serviceDeployments: [{ status: "ROLLBACK_IN_PROGRESS", statusReason: "circuit breaker", circuitBreaker: { status: "TRIGGERED", failureCount: 3, threshold: 3 } }],
    };
    const calls = ecs.updateCalls;
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "RECOVERY_IN_PROGRESS" });
    expect(ecs.updateCalls).toBe(calls);
    ecs.serviceState = {
      ...steady(TD3),
      serviceDeployments: [{ status: "ROLLBACK_SUCCESSFUL", circuitBreaker: { status: "TRIGGERED", failureCount: 3, threshold: 3 } }],
    };
    const observed = (await executor.execute("deployment.health.refresh", { deploymentId: failed.id }, ctx(principal(ORG_A)))).output as {
      recovery: { status: string; provenance: string; sourceDeploymentId: string };
    };
    expect(observed.recovery.status).toBe("AWS_MANAGED_ROLLED_BACK");
    expect(observed.recovery.provenance).toBe("AWS_MANAGED");
    expect(observed.recovery.sourceDeploymentId).toBe(failed.id);
    expect(failed.status).toBe("VERIFICATION_FAILED");
    expect(ecs.updateCalls).toBe(calls);
    ecs.serviceState = { ...steady(TD4), serviceDeployments: [{ status: "ROLLBACK_FAILED" }] };
    const broken = (await executor.execute("deployment.health.refresh", { deploymentId: goodB.deploymentId }, ctx(principal(ORG_A)))).output as { recovery?: { status: string } };
    expect(broken.recovery?.status).toBe("RECOVERY_FAILED");
    expect(ecs.updateCalls).toBe(calls);
  });

  it("fails closed when the provider leaves the old revision or the artifact disappears", async () => {
    const { binding, goodB, failed } = await history();
    ecs.mode = "stale";
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    ecs.mode = "missing-task";
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "ROLLBACK_NOT_AVAILABLE" });
    ecs.mode = "missing-image";
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failed.id, rollbackTargetDeploymentId: goodB.deploymentId }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "ROLLBACK_NOT_AVAILABLE" });
  });

  it("leaves a still-rolling rollback pending", async () => {
    const { binding, goodB, failed } = await history();
    ecs.mode = "progress";
    const pending = (await executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A), true))).output as { status: string };
    expect(pending.status).toBe("ROLLBACK_PENDING_VERIFICATION");
  });

  it("fails recovery when the rollout completes without healthy tasks", async () => {
    const { binding, goodB, failed } = await history();
    ecs.mode = "unhealthy";
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: failed.id,
      approval: approval(binding, failed.id, goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "RECOVERY_FAILED" });
  });

  it("maps provider failures and refuses a rollback when nothing was verified", async () => {
    const binding = await bind("first");
    ecs.mode = "failed";
    let failedId = "";
    try {
      await deploy(binding, TD2, SHA);
    } catch (error) {
      const app = error as { code?: string; details?: { deploymentId?: string } };
      if (app.code !== "VERIFICATION_FAILED" || !app.details?.deploymentId) throw error;
      failedId = app.details.deploymentId;
    }
    ecs.mode = "steady";
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: failedId }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "ROLLBACK_NOT_AVAILABLE" });

    const later = await history("later");
    ecs.mode = "throttle";
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: later.failed.id,
      approval: approval(later.binding, later.failed.id, later.goodB.deploymentId, TD3),
    }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "RATE_LIMITED" });
    ecs.mode = "denied";
    ecs.serviceState = steady(TD4);
    await expect(executor.execute("deployment.rollback.execute", {
      deploymentId: later.failed.id,
      rollbackTargetDeploymentId: later.goodA.deploymentId,
      approval: approval(later.binding, later.failed.id, later.goodA.deploymentId, TD2),
    }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
    ecs.mode = "missing-service";
    await expect(executor.execute("deployment.rollback.plan", { deploymentId: later.failed.id }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
