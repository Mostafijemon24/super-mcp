import { beforeEach, describe, expect, it } from "vitest";
import type { Principal, Role } from "@super-mcp/authorization";
import { FORBIDDEN_CLOUD_TOOL_IDS } from "@super-mcp/cloud";
import { ConnectionStatus, Errors, Logger } from "@super-mcp/core";
import { InMemoryConnectionStore, type Connection } from "@super-mcp/connections";
import {
  ProviderRegistry,
  ToolExecutor,
  ToolRegistry,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
} from "@super-mcp/registry";
import { awsProvider, AWS_PROVIDER_ID, AWS_SCOPES } from "@super-mcp/aws";
import { DeploymentService, MemoryDeploymentStore, createDeploymentTools } from "./index.js";
import type { EcsDeploymentPort, GitHubDeploymentPort } from "./ports.js";
import type { DeploymentApproval, DeploymentBinding, EcsServiceSnapshot, TaskDefinitionSnapshot } from "./types.js";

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
const DIGEST = `sha256:${"ab".repeat(32)}`;
const IMAGE = `${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/api@${DIGEST}`;
const CURRENT = `arn:aws:ecs:${REGION}:${ACCOUNT}:task-definition/api:1`;
const TARGET = `arn:aws:ecs:${REGION}:${ACCOUNT}:task-definition/api:2`;
const OTHER_TD = `arn:aws:ecs:${REGION}:210987654321:task-definition/api:2`;
const CLUSTER = `arn:aws:ecs:${REGION}:${ACCOUNT}:cluster/web`;
const SERVICE = `arn:aws:ecs:${REGION}:${ACCOUNT}:service/web/api`;
const ECR = `arn:aws:ecr:${REGION}:${ACCOUNT}:repository/api`;
const SECRET = "IQoJb3JpZ2luX2VjEsessionSECRET";
const TOKEN = "cfat_0123456789abcdefTOKEN";

class FakeGitHub implements GitHubDeploymentPort {
  calls = 0;
  readonly commits = new Set<string>([`acme/widgets@${SHA}`, `acme/widgets@${SHA2}`, `acme/widgets@${SHA3}`, `acme/widgets@${SHA4}`]);
  checks: Array<{ name: string; status: string; conclusion?: string }> = [
    { name: "ci", status: "completed", conclusion: "success" },
  ];
  runs = new Map<string, { id: number; status: string; conclusion?: string; headSha?: string }>([
    ["acme/widgets:77", { id: 77, status: "completed", conclusion: "success", headSha: SHA }],
  ]);

  async resolveRepository(principal: Principal, connectionId: string) {
    this.calls += 1;
    if (principal.organizationId !== ORG_A || connectionId !== GH) throw Errors.notFound("GitHub connection not found");
    return { installationId: "42", repositoryId: "100", fullName: "acme/widgets" };
  }
  async getCommit(principal: Principal, connectionId: string, fullName: string, sha: string) {
    this.calls += 1;
    if (principal.organizationId !== ORG_A || connectionId !== GH || fullName !== "acme/widgets") {
      throw Errors.notFound("Repository not found");
    }
    if (!this.commits.has(`${fullName}@${sha}`)) throw Errors.notFound("Commit not found");
    return { sha };
  }
  async listChecks(principal: Principal, connectionId: string, fullName: string, sha: string) {
    this.calls += 1;
    if (!this.commits.has(`${fullName}@${sha}`)) throw Errors.notFound("Commit not found");
    void principal;
    void connectionId;
    return this.checks;
  }
  async getWorkflowRun(_principal: Principal, _connectionId: string, fullName: string, runId: number) {
    this.calls += 1;
    const run = this.runs.get(`${fullName}:${runId}`);
    if (!run) throw Errors.notFound("Workflow run not found");
    return run;
  }
}

type Mode = "steady" | "stale" | "failed" | "progress" | "lie" | "throttle" | "denied" | "unavailable" | "missing-service" | "missing-task" | "missing-image";

class FakeEcs implements EcsDeploymentPort {
  calls = 0;
  updateCalls = 0;
  describeTaskCalls = 0;
  updates: { cluster: string; service: string; taskDefinition: string }[] = [];
  mode: Mode = "steady";
  hold: Promise<void> | undefined;
  clusters = [{ name: "web", arn: CLUSTER }];
  secret = SECRET;
  token = TOKEN;
  serviceState: EcsServiceSnapshot = steady(CURRENT);

  async describeAccount(principal: Principal, connectionId: string) {
    this.calls += 1;
    if (principal.organizationId !== ORG_A || connectionId !== AWS) throw Errors.notFound("AWS connection not found");
    return { accountId: ACCOUNT, partition: "aws", regions: [REGION] };
  }
  async listClusters() {
    this.calls += 1;
    return this.clusters;
  }
  async listServices() {
    this.calls += 1;
    return [{ ...this.serviceState, deployments: [] }];
  }
  async listRepositories() {
    this.calls += 1;
    return [{ name: "api", arn: ECR }];
  }
  async describeTaskDefinition(_p: Principal, _c: string, _a: string, _r: string, arn: string) {
    this.describeTaskCalls += 1;
    if (this.mode === "missing-task" && arn === TARGET) throw Errors.notFound("ECS task definition not found");
    return taskDef(arn);
  }
  async describeImage() {
    this.calls += 1;
    if (this.mode === "missing-image") throw Errors.notFound("ECR image not found");
    return { imageDigest: DIGEST };
  }
  async describeService() {
    this.calls += 1;
    if (this.mode === "missing-service") throw Errors.notFound("ECS service not found");
    return this.serviceState;
  }
  async listServiceDeployments() {
    this.calls += 1;
    return this.serviceState.serviceDeployments ?? [];
  }
  async updateTaskDefinition(_p: Principal, _c: string, _a: string, _r: string, input: { cluster: string; service: string; taskDefinition: string }) {
    this.updateCalls += 1;
    this.updates.push(input);
    if (this.hold) await this.hold;
    if (this.mode === "throttle") throw Errors.rateLimited("AWS throttled the request");
    if (this.mode === "denied") throw Errors.scopeRequired([], "AWS denied this operation");
    if (this.mode === "unavailable") throw Errors.providerUnavailable("AWS is unavailable");
    if (this.mode === "steady") this.serviceState = steady(TARGET);
    if (this.mode === "failed") {
      this.serviceState = { ...steady(CURRENT), deployments: [{ taskDefinition: TARGET, rolloutState: "FAILED" }] };
    }
    if (this.mode === "progress") {
      this.serviceState = { ...steady(TARGET), runningCount: 1, deployments: [{ taskDefinition: TARGET, rolloutState: "IN_PROGRESS" }] };
    }
    if (this.mode === "lie") {
      this.serviceState = { ...steady(CURRENT), deployments: [{ taskDefinition: TARGET, rolloutState: "COMPLETED" }] };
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
    circuitBreaker: { enable: true, rollback: false },
  };
}

function taskDef(arn: string): TaskDefinitionSnapshot {
  const revision = Number(arn.split(":").at(-1));
  return {
    taskDefinitionArn: arn,
    family: "api",
    revision,
    status: "ACTIVE",
    containers: [{ name: "api", image: arn === TARGET ? IMAGE : `${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/api@sha256:${"cd".repeat(32)}` }],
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

class CollectingAuditor implements Auditor {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry) {
    this.entries.push(entry);
  }
}

function principal(org: string, role: Role = "MANAGER"): Principal {
  return { userId: "99999999-9999-9999-9999-999999999999", organizationId: org, role };
}

function ctx(p: Principal, approved = false) {
  return {
    principal: p,
    requestId: "req-1",
    executionId: "exec-1",
    ...(approved ? { approval: { approved: true, approvedBy: "approver-1" } } : {}),
  };
}

function approval(binding: DeploymentBinding, patch: Partial<DeploymentApproval> = {}): DeploymentApproval {
  return {
    bindingId: binding.id,
    commitSha: SHA,
    awsAccountId: ACCOUNT,
    awsRegion: REGION,
    ecsClusterArn: CLUSTER,
    ecsServiceArn: SERVICE,
    currentTaskDefinitionArn: CURRENT,
    targetTaskDefinitionArn: TARGET,
    targetImageDigest: DIGEST,
    environment: binding.environment,
    risk: "HIGH",
    ...patch,
  };
}

describe("Phase 14 ECS deployment", () => {
  const logs: string[] = [];
  let github: FakeGitHub;
  let ecs: FakeEcs;
  let executor: ToolExecutor;
  let auditor: CollectingAuditor;

  beforeEach(async () => {
    logs.length = 0;
    github = new FakeGitHub();
    ecs = new FakeEcs();
    const store = new InMemoryConnectionStore();
    const scopes = [AWS_SCOPES.ECS_READ, AWS_SCOPES.ECR_READ, AWS_SCOPES.ACCOUNTS_READ];
    for (const org of [ORG_A, ORG_B]) {
      const connection: Connection = {
        id: AWS,
        organizationId: org,
        userId: "99999999-9999-9999-9999-999999999999",
        providerId: AWS_PROVIDER_ID,
        status: ConnectionStatus.CONNECTED,
        scopes,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      await store.create(org === ORG_A ? connection : { ...connection, id: "44444444-4444-4444-4444-444444444444" });
    }
    const registry = new ToolRegistry();
    const providers = new ProviderRegistry();
    providers.register(awsProvider);
    const service = new DeploymentService({
      store: new MemoryDeploymentStore(),
      github,
      ecs,
      logger: new Logger({ sink: (line) => logs.push(line) }),
      verification: { initialDelayMs: 0, intervalMs: 0, maxPolls: 2, sleep: async () => undefined },
    });
    for (const tool of createDeploymentTools(service)) registry.registerTool(tool);
    auditor = new CollectingAuditor();
    executor = new ToolExecutor({ registry, providers, connections: new StoreChecker(store), auditor });
  });

  async function bind(environment: "staging" | "production" = "staging", name = "web") {
    const output = (await executor.execute(
      "deployment.binding.create",
      {
        name,
        environment,
        githubConnectionId: GH,
        repository: "acme/widgets",
        awsConnectionId: AWS,
        region: REGION,
        cluster: "web",
        service: "api",
        ecrRepository: "api",
        taskDefinitionFamily: "api",
        containerName: "api",
      },
      ctx(principal(ORG_A)),
    )).output as DeploymentBinding;
    ecs.updateCalls = 0;
    ecs.updates = [];
    ecs.describeTaskCalls = 0;
    return output;
  }

  function executeInput(binding: DeploymentBinding, patch: Record<string, unknown> = {}) {
    return {
      bindingId: binding.id,
      commitSha: SHA,
      taskDefinitionArn: TARGET,
      approval: approval(binding),
      ...patch,
    };
  }

  it("plans without mutating and deploys only after an independent steady read", async () => {
    const binding = await bind();
    const plan = (await executor.execute("deployment.plan", { bindingId: binding.id, commitSha: SHA, taskDefinitionArn: TARGET }, ctx(principal(ORG_A)))).output as { status: string; risk: { requiresApproval: boolean }; current: { circuitBreaker: { enable: boolean } } };
    expect(plan.status).toBe("PLAN_CREATED");
    expect(plan.risk.requiresApproval).toBe(true);
    expect(plan.current.circuitBreaker.enable).toBe(true);
    expect(ecs.updateCalls).toBe(0);
    const deployed = (await executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).output as { status: string; verification: { taskDefinitionVerified: boolean } };
    expect(deployed.status).toBe("DEPLOYED");
    expect(deployed.verification.taskDefinitionVerified).toBe(true);
    expect(ecs.updates).toEqual([{ cluster: CLUSTER, service: SERVICE, taskDefinition: TARGET }]);
    expect(JSON.stringify(deployed) + logs.join("\n") + JSON.stringify(auditor.entries)).not.toContain(SECRET);
    expect(JSON.stringify(deployed) + logs.join("\n")).not.toContain(TOKEN);
  });

  it("requires approval and refuses extra destination fields", async () => {
    const binding = await bind();
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await expect(executor.execute("deployment.execute", { ...executeInput(binding), accountId: ACCOUNT }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(executor.execute("deployment.execute", { ...executeInput(binding), roleArn: "arn:aws:iam::123456789012:role/Other" }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "VALIDATION" });
    expect(ecs.updateCalls).toBe(0);
  });

  it("blocks operators and viewers from execution and creation", async () => {
    const binding = await bind();
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A, "OPERATOR"), true))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(executor.execute("deployment.binding.create", { name: "other" }, ctx(principal(ORG_A, "VIEWER")))).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(ecs.updateCalls).toBe(0);
  });

  it("hides another tenant's binding and does not call a provider", async () => {
    const binding = await bind();
    github.calls = 0;
    ecs.calls = 0;
    await expect(executor.execute("deployment.binding.get", { bindingId: binding.id }, ctx(principal(ORG_B)))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_B), true))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(github.calls).toBe(0);
    expect(ecs.updateCalls).toBe(0);
  });

  it("rejects an unapproved region, an unknown region, and an ambiguous cluster", async () => {
    await expect(executor.execute("deployment.binding.create", createBody({ region: "eu-west-1", name: "eu" }), ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(executor.execute("deployment.binding.create", createBody({ region: "mars-1", name: "mars" }), ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "VALIDATION" });
    ecs.clusters = [{ name: "web", arn: CLUSTER }, { name: "web", arn: `${CLUSTER}-2` }];
    await expect(executor.execute("deployment.binding.create", createBody({ name: "amb" }), ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
  });

  it("rejects repository, commit, workflow, and check failures before mutation", async () => {
    const binding = await bind();
    github.commits.delete(`acme/widgets@${SHA}`);
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "NOT_FOUND" });
    github.commits.add(`acme/widgets@${SHA}`);
    github.runs.delete("acme/widgets:77");
    github.runs.set("other/repo:77", { id: 77, status: "completed", conclusion: "success", headSha: SHA });
    await expect(executor.execute("deployment.execute", executeInput(binding, { workflowRunId: 77 }), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "NOT_FOUND" });
    github.runs.set("acme/widgets:78", { id: 78, status: "completed", conclusion: "success", headSha: SHA2 });
    await expect(executor.execute("deployment.execute", { ...executeInput(binding, { workflowRunId: 78 }), approval: approval(binding, { workflowRunId: 78 }) }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "CONFLICT" });
    github.runs.set("acme/widgets:79", { id: 79, status: "completed", conclusion: "failure", headSha: SHA });
    await expect(executor.execute("deployment.execute", { ...executeInput(binding, { workflowRunId: 79 }), approval: approval(binding, { workflowRunId: 79 }) }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "BLOCKED" });
    github.checks = [{ name: "ci", status: "completed", conclusion: "failure" }];
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "BLOCKED" });
    expect(ecs.updateCalls).toBe(0);
  });

  it("requires a workflow run in production and an immutable image everywhere", async () => {
    const production = await bind("production", "prod");
    await expect(executor.execute("deployment.execute", executeInput(production), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "REQUIRES_INPUT" });
    const mutable = taskDef(TARGET);
    ecs.describeTaskDefinition = async () => ({ ...mutable, containers: [{ name: "api", image: `${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/api:latest` }] });
    await expect(executor.execute("deployment.execute", executeInput(await bind()), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "BLOCKED" });
    expect(ecs.updateCalls).toBe(0);
  });

  it("rejects a family mismatch, a foreign account, and a missing image before mutation", async () => {
    const binding = await bind();
    const original = ecs.describeTaskDefinition.bind(ecs);
    ecs.describeTaskDefinition = async (_p, _c, _a, _r, arn) => ({ ...taskDef(arn), family: "other" });
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "BLOCKED" });
    ecs.describeTaskDefinition = original;
    ecs.describeTaskCalls = 0;
    await expect(executor.execute("deployment.execute", { ...executeInput(binding, { taskDefinitionArn: OTHER_TD }), approval: approval(binding, { targetTaskDefinitionArn: OTHER_TD }) }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(ecs.describeTaskCalls).toBe(0);
    ecs.mode = "missing-image";
    await expect(executor.execute("deployment.execute", executeInput(binding, { commitSha: SHA2, approval: approval(binding, { commitSha: SHA2 }) }), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "BLOCKED" });
    expect(ecs.updateCalls).toBe(0);
  });

  it("rejects a changed approval and a stale service", async () => {
    const binding = await bind();
    await expect(executor.execute("deployment.execute", { ...executeInput(binding), approval: approval(binding, { commitSha: SHA2 }) }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(executor.execute("deployment.execute", { ...executeInput(binding), approval: approval(binding, { targetTaskDefinitionArn: CURRENT }) }, ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "CONFLICT" });
    ecs.serviceState = steady(`arn:aws:ecs:${REGION}:${ACCOUNT}:task-definition/api:9`);
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "CONFLICT" });
    expect(ecs.updateCalls).toBe(0);
  });

  it("is idempotent and rejects a second in-flight deployment", async () => {
    const binding = await bind();
    const first = (await executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).output as { deploymentId: string };
    const second = (await executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).output as { deploymentId: string };
    expect(second.deploymentId).toBe(first.deploymentId);
    expect(ecs.updateCalls).toBe(1);
    let release: () => void = () => undefined;
    ecs.hold = new Promise((resolve) => { release = resolve; });
    ecs.serviceState = steady(CURRENT);
    const other = executeInput(binding, { commitSha: SHA2, approval: approval(binding, { commitSha: SHA2 }) });
    const racing = executor.execute("deployment.execute", other, ctx(principal(ORG_A), true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(
      executor.execute("deployment.execute", executeInput(binding, { commitSha: SHA3, approval: approval(binding, { commitSha: SHA3 }) }), ctx(principal(ORG_A), true)),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    release();
    await racing;
  });

  it("fails closed when the provider lies, stalls, or throttles", async () => {
    const binding = await bind();
    ecs.mode = "stale";
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    ecs.mode = "lie";
    ecs.serviceState = steady(CURRENT);
    await expect(executor.execute("deployment.execute", executeInput(binding, { commitSha: SHA2, approval: approval(binding, { commitSha: SHA2 }) }), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    ecs.mode = "progress";
    ecs.serviceState = steady(CURRENT);
    const pending = (await executor.execute("deployment.execute", executeInput(binding, { commitSha: SHA3, approval: approval(binding, { commitSha: SHA3 }) }), ctx(principal(ORG_A), true))).output as { status: string; deploymentId: string };
    expect(pending.status).toBe("PENDING_VERIFICATION");
    ecs.serviceState = steady(CURRENT);
    await expect(executor.execute("deployment.mutation.verify", { deploymentId: pending.deploymentId }, ctx(principal(ORG_A)))).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
  });

  it("maps throttling to RATE_LIMITED and does not retry the mutation", async () => {
    const binding = await bind();
    ecs.mode = "throttle";
    await expect(executor.execute("deployment.execute", executeInput(binding), ctx(principal(ORG_A), true))).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(ecs.updateCalls).toBe(1);
  });

  it("does not register a generic deploy or cloud request tool", () => {
    const ids = createDeploymentTools(new DeploymentService({ store: new MemoryDeploymentStore(), github, ecs })).map((tool) => tool.id);
    for (const forbidden of [...FORBIDDEN_CLOUD_TOOL_IDS, "deployment.request", "aws.ecs.request"]) {
      expect(ids).not.toContain(forbidden);
    }
  });
});

function createBody(patch: Record<string, unknown>) {
  return {
    name: "web",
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
    ...patch,
  };
}
