import type { Principal } from "@super-mcp/authorization";
import { Errors } from "@super-mcp/core";
import type { AwsService } from "@super-mcp/aws";
import type { GitHubService } from "@super-mcp/github";
import { assertArnScope } from "./arn.js";
import type { EcsServiceSnapshot, TaskDefinitionSnapshot } from "./types.js";

export interface ResolvedRepository {
  readonly installationId: string;
  readonly repositoryId: string;
  readonly fullName: string;
}

export interface GitHubDeploymentPort {
  resolveRepository(principal: Principal, connectionId: string, repository: string): Promise<ResolvedRepository>;
  getCommit(principal: Principal, connectionId: string, fullName: string, sha: string): Promise<{ sha: string }>;
  listChecks(
    principal: Principal,
    connectionId: string,
    fullName: string,
    sha: string,
  ): Promise<Array<{ name: string; status: string; conclusion?: string }>>;
  getWorkflowRun(
    principal: Principal,
    connectionId: string,
    fullName: string,
    runId: number,
  ): Promise<{ id: number; status: string; conclusion?: string; headSha?: string }>;
}

export interface AwsAccountView {
  readonly accountId: string;
  readonly partition: string;
  readonly regions: readonly string[];
}

export interface NamedArn {
  readonly name: string;
  readonly arn: string;
}

export interface EcsDeploymentPort {
  describeAccount(principal: Principal, connectionId: string): Promise<AwsAccountView>;
  listClusters(principal: Principal, connectionId: string, accountId: string, region: string): Promise<NamedArn[]>;
  listServices(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    clusterName: string,
  ): Promise<EcsServiceSnapshot[]>;
  listRepositories(principal: Principal, connectionId: string, accountId: string, region: string): Promise<NamedArn[]>;
  describeTaskDefinition(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    taskDefinitionArn: string,
  ): Promise<TaskDefinitionSnapshot>;
  describeImage(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    repositoryName: string,
    imageDigest: string,
  ): Promise<{ imageDigest: string }>;
  describeService(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    clusterArn: string,
    serviceArn: string,
  ): Promise<EcsServiceSnapshot>;
  listServiceDeployments(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    clusterArn: string,
    serviceArn: string,
  ): Promise<NonNullable<EcsServiceSnapshot["serviceDeployments"]>>;
  updateTaskDefinition(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    input: { cluster: string; service: string; taskDefinition: string },
  ): Promise<{ requestId?: string }>;
}

export class GitHubDeploymentAdapter implements GitHubDeploymentPort {
  constructor(private readonly github: GitHubService) {}

  async resolveRepository(principal: Principal, connectionId: string, repository: string): Promise<ResolvedRepository> {
    const target = await this.github.resolveTarget(principal, { connectionId });
    const repo = await this.github.resolveRepo(principal, target, repository);
    if (!target.account.installationId) throw Errors.notFound("GitHub installation not found");
    return {
      installationId: String(target.account.installationId),
      repositoryId: String(repo.id),
      fullName: repo.fullName,
    };
  }

  async getCommit(principal: Principal, connectionId: string, fullName: string, sha: string) {
    const target = await this.github.resolveTarget(principal, { connectionId });
    const commit = await this.github.getCommit(principal, target, fullName, sha);
    return { sha: commit.sha };
  }

  async listChecks(principal: Principal, connectionId: string, fullName: string, sha: string) {
    const target = await this.github.resolveTarget(principal, { connectionId });
    const checks = await this.github.listChecks(principal, target, fullName, sha);
    return checks.map((check) => ({
      name: check.name,
      status: check.status,
      ...(check.conclusion ? { conclusion: check.conclusion } : {}),
    }));
  }

  async getWorkflowRun(principal: Principal, connectionId: string, fullName: string, runId: number) {
    const target = await this.github.resolveTarget(principal, { connectionId });
    const run = await this.github.getWorkflowRun(principal, target, fullName, runId);
    return {
      id: run.id,
      status: run.status,
      ...(run.conclusion ? { conclusion: run.conclusion } : {}),
      ...(run.headSha ? { headSha: run.headSha } : {}),
    };
  }
}

export class AwsEcsDeploymentAdapter implements EcsDeploymentPort {
  constructor(private readonly aws: AwsService) {}

  async describeAccount(principal: Principal, connectionId: string): Promise<AwsAccountView> {
    const accounts = await this.aws.listAccounts(principal, { connectionId });
    const account = accounts[0];
    if (!account) throw Errors.notFound("AWS connection not found");
    return { accountId: account.accountId, partition: account.partition, regions: account.regions };
  }

  async listClusters(principal: Principal, connectionId: string, accountId: string, region: string) {
    const account = await this.describeAccount(principal, connectionId);
    if (account.accountId !== accountId) throw Errors.notFound("AWS account is outside this connection");
    const clusters = await this.aws.listClusters(principal, { connectionId, accountId, region });
    const scoped: NamedArn[] = [];
    for (const cluster of clusters) {
      const arn = cluster.arn ?? `arn:${account.partition}:ecs:${region}:${accountId}:cluster/${cluster.name}`;
      try {
        assertArnScope(arn, { partition: account.partition, service: "ecs", region, accountId });
      } catch {
        continue;
      }
      scoped.push({ name: cluster.name, arn });
    }
    return scoped;
  }

  async listServices(principal: Principal, connectionId: string, accountId: string, region: string, clusterName: string) {
    const account = await this.describeAccount(principal, connectionId);
    const services = await this.aws.listServices(principal, { connectionId, accountId, region }, clusterName);
    return services.flatMap((service) => {
      const arn = service.arn ?? `arn:${account.partition}:ecs:${region}:${accountId}:service/${clusterName}/${service.service}`;
      try {
        assertArnScope(arn, { partition: account.partition, service: "ecs", region, accountId });
      } catch {
        return [];
      }
      return [toSnapshot(service.service, arn, service.taskDefinition, service)];
    });
  }

  async listRepositories(principal: Principal, connectionId: string, accountId: string, region: string) {
    const account = await this.describeAccount(principal, connectionId);
    const repositories = await this.aws.listRepositories(principal, { connectionId, accountId, region });
    const scoped: NamedArn[] = [];
    for (const repository of repositories) {
      const arn =
        repository.repositoryArn ??
        `arn:${account.partition}:ecr:${region}:${accountId}:repository/${repository.repositoryName}`;
      try {
        assertArnScope(arn, { partition: account.partition, service: "ecr", region, accountId });
      } catch {
        continue;
      }
      scoped.push({ name: repository.repositoryName, arn });
    }
    return scoped;
  }

  async describeTaskDefinition(principal: Principal, connectionId: string, accountId: string, region: string, taskDefinitionArn: string) {
    return this.aws.describeTaskDefinition(principal, { connectionId, accountId, region }, taskDefinitionArn);
  }

  async describeImage(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    repositoryName: string,
    imageDigest: string,
  ) {
    const image = await this.aws.describeImage(principal, { connectionId, accountId, region }, repositoryName, imageDigest);
    return { imageDigest: image.imageDigest };
  }

  async describeService(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    clusterArn: string,
    serviceArn: string,
  ) {
    const detail = await this.aws.describeBoundService(principal, {
      connectionId,
      accountId,
      region,
      cluster: clusterArn,
      service: serviceArn,
    });
    if (detail.arn && detail.arn !== serviceArn) throw Errors.notFound("ECS service not found");
    return {
      name: detail.service,
      arn: detail.arn ?? serviceArn,
      ...(detail.taskDefinition ? { taskDefinitionArn: detail.taskDefinition } : {}),
      ...(detail.desiredCount !== undefined ? { desiredCount: detail.desiredCount } : {}),
      ...(detail.runningCount !== undefined ? { runningCount: detail.runningCount } : {}),
      ...(detail.pendingCount !== undefined ? { pendingCount: detail.pendingCount } : {}),
      ...(detail.status ? { status: detail.status } : {}),
      deployments: detail.deployments.map((deployment) => ({
        ...(deployment.taskDefinition ? { taskDefinition: deployment.taskDefinition } : {}),
        ...(deployment.rolloutState ? { rolloutState: deployment.rolloutState } : {}),
        ...(deployment.rolloutStateReason ? { rolloutStateReason: deployment.rolloutStateReason } : {}),
        ...(deployment.status ? { status: deployment.status } : {}),
        ...(deployment.desiredCount !== undefined ? { desiredCount: deployment.desiredCount } : {}),
        ...(deployment.runningCount !== undefined ? { runningCount: deployment.runningCount } : {}),
        ...(deployment.pendingCount !== undefined ? { pendingCount: deployment.pendingCount } : {}),
      })),
      ...(detail.circuitBreaker ? { circuitBreaker: detail.circuitBreaker } : {}),
    };
  }

  async updateTaskDefinition(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    input: { cluster: string; service: string; taskDefinition: string },
  ) {
    return this.aws.updateBoundTaskDefinition(principal, {
      connectionId,
      accountId,
      region,
      cluster: input.cluster,
      service: input.service,
      taskDefinition: input.taskDefinition,
    });
  }

  async listServiceDeployments(
    principal: Principal,
    connectionId: string,
    accountId: string,
    region: string,
    clusterArn: string,
    serviceArn: string,
  ) {
    const listed = await this.aws.listBoundServiceDeployments(principal, {
      connectionId,
      accountId,
      region,
      cluster: clusterArn,
      service: serviceArn,
    });
    return listed.map((deployment) => ({
      ...(deployment.arn ? { arn: deployment.arn } : {}),
      ...(deployment.status ? { status: deployment.status } : {}),
      ...(deployment.statusReason ? { statusReason: deployment.statusReason } : {}),
      ...(deployment.targetServiceRevisionArn ? { targetServiceRevisionArn: deployment.targetServiceRevisionArn } : {}),
      ...(deployment.circuitBreaker ? { circuitBreaker: deployment.circuitBreaker } : {}),
    }));
  }
}

function toSnapshot(
  name: string,
  arn: string,
  taskDefinition: string | undefined,
  counts: { desiredCount?: number; runningCount?: number; pendingCount?: number; status?: string },
): EcsServiceSnapshot {
  return {
    name,
    arn,
    ...(taskDefinition ? { taskDefinitionArn: taskDefinition } : {}),
    ...(counts.desiredCount !== undefined ? { desiredCount: counts.desiredCount } : {}),
    ...(counts.runningCount !== undefined ? { runningCount: counts.runningCount } : {}),
    ...(counts.pendingCount !== undefined ? { pendingCount: counts.pendingCount } : {}),
    ...(counts.status ? { status: counts.status } : {}),
    deployments: [],
  };
}
