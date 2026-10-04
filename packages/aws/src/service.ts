import { AppError, ConnectionStatus, Errors } from "@super-mcp/core";
import type { Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import { CLOUD_CONSISTENCY, cloudResource, type CloudResourceReference } from "@super-mcp/cloud";
import type { Connection, ConnectionManager } from "@super-mcp/connections";
import { assertMetricNamespace, validateMetricQuery } from "./cloudwatch.js";
import type { AwsControlPlane } from "./plane.js";
import { resolveApprovedAccount, resolveApprovedRole, resolveRegion, resolveUnique } from "./resolvers.js";
import { AWS_PROVIDER_ID, AWS_SCOPES, type AwsScope } from "./scopes.js";
import { AwsSessionBroker } from "./session.js";
import type {
  AwsAccountContext,
  AwsTemporaryCredentials,
  CfStack,
  Ec2Instance,
  EcrImage,
  EcrRepository,
  EcsCluster,
  EcsService,
  EcsServiceDetail,
  EcsServiceDeployment,
  EcsTaskDefinition,
  HostedZone,
  MetricQuery,
  S3Bucket,
} from "./types.js";

export interface AwsSelector {
  readonly connectionId?: string;
  readonly accountId?: string;
  readonly region?: string;
  readonly roleArn?: string;
}

export interface AwsServiceDeps {
  readonly connections: ConnectionManager;
  readonly plane: AwsControlPlane;
  readonly authz?: AuthorizationService;
  readonly now?: () => number;
}

interface Opened {
  readonly connection: Connection;
  readonly account: AwsAccountContext;
  readonly creds: AwsTemporaryCredentials;
  readonly region?: string;
}

/**
 * AWS orchestration. Reads resolve tenant → connection → approved account →
 * approved role → region before STS. The only mutation is
 * `updateBoundTaskDefinition`, which sends cluster, service, and task definition.
 * Temporary credentials stay in the session broker.
 */
export class AwsService {
  private readonly authz: AuthorizationService;
  private readonly broker: AwsSessionBroker;

  constructor(private readonly deps: AwsServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.broker = new AwsSessionBroker(deps.plane, deps.now);
  }

  async listConnections(principal: Principal): Promise<
    Array<{ connectionId: string; status: string; accountId?: string; roleArn?: string }>
  > {
    const conns = await this.deps.connections.listAccounts(principal.organizationId, AWS_PROVIDER_ID);
    return conns.map((connection) => {
      const account = connection.account as AwsAccountContext | undefined;
      return {
        connectionId: connection.id,
        status: connection.status,
        ...(account?.accountId ? { accountId: account.accountId } : {}),
        ...(account?.roleArn ? { roleArn: account.roleArn } : {}),
      };
    });
  }

  async listAccounts(principal: Principal, selector: AwsSelector = {}): Promise<
    Array<{
      connectionId: string;
      accountId: string;
      partition: string;
      roleArn: string;
      roleName?: string;
      regions: readonly string[];
    }>
  > {
    this.authz.requirePermission(principal, "aws.accounts.read");
    const conns = selector.connectionId
      ? [await this.requireConnection(principal, selector.connectionId)]
      : (await this.deps.connections.listAccounts(principal.organizationId, AWS_PROVIDER_ID)).filter(
          (connection) => connection.status === ConnectionStatus.CONNECTED,
        );
    return conns.map((connection) => {
      const account = accountOf(connection);
      resolveApprovedAccount(account, selector.accountId);
      return {
        connectionId: connection.id,
        accountId: account.accountId,
        partition: account.partition,
        roleArn: account.roleArn,
        ...(account.displayName ? { roleName: account.displayName } : {}),
        regions: account.allowedRegions,
      };
    });
  }

  async testConnection(principal: Principal, selector: AwsSelector = {}): Promise<{
    accountId: string;
    partition: string;
    roleArn: string;
    callerIdentity: { accountId: string; arn: string; userId: string };
    requestId?: string;
    consistency: "OBSERVED";
  }> {
    const opened = await this.open(principal, selector, AWS_SCOPES.CONNECTION_READ);
    const identity = await this.deps.plane.getCallerIdentity(opened.creds, opened.account.partition);
    if (identity.data.accountId !== opened.account.accountId) {
      throw Errors.forbidden("Caller identity does not match the connected AWS account");
    }
    return {
      accountId: opened.account.accountId,
      partition: opened.account.partition,
      roleArn: opened.account.roleArn,
      callerIdentity: identity.data,
      ...(identity.requestId ? { requestId: identity.requestId } : {}),
      consistency: CLOUD_CONSISTENCY.OBSERVED,
    };
  }

  async listInstances(principal: Principal, selector: AwsSelector): Promise<Ec2Instance[]> {
    const opened = await this.open(principal, selector, AWS_SCOPES.EC2_READ, { region: true });
    const result = await this.deps.plane.listEc2Instances(opened.creds, opened.region!);
    return result.data;
  }

  async getInstance(principal: Principal, selector: AwsSelector, instance: string): Promise<Ec2Instance & { resource: CloudResourceReference }> {
    const opened = await this.open(principal, selector, AWS_SCOPES.EC2_READ, { region: true });
    const instances = (await this.deps.plane.listEc2Instances(opened.creds, opened.region!)).data;
    const found = resolveUnique(
      instances.map((item) => ({ ...item, id: item.instanceId, name: item.name })),
      instance,
      "EC2 instance",
    );
    return {
      ...found,
      resource: cloudResource({
        provider: "aws",
        accountId: opened.account.accountId,
        region: opened.region,
        service: "ec2",
        resourceType: "instance",
        resourceId: found.instanceId,
      }),
    };
  }

  async listClusters(principal: Principal, selector: AwsSelector): Promise<EcsCluster[]> {
    const opened = await this.open(principal, selector, AWS_SCOPES.ECS_READ, { region: true });
    return (await this.deps.plane.listEcsClusters(opened.creds, opened.region!)).data;
  }

  async listServices(principal: Principal, selector: AwsSelector, cluster?: string): Promise<EcsService[]> {
    const opened = await this.open(principal, selector, AWS_SCOPES.ECS_READ, { region: true });
    const clusterName = await this.resolveCluster(opened, cluster);
    return (await this.deps.plane.listEcsServices(opened.creds, opened.region!, clusterName)).data;
  }

  async getService(
    principal: Principal,
    selector: AwsSelector,
    service: string,
    cluster?: string,
  ): Promise<EcsService & { resource: CloudResourceReference }> {
    const services = await this.listServices(principal, selector, cluster);
    const found = resolveUnique(
      services.map((item) => ({ ...item, id: item.service, name: item.service })),
      service,
      "ECS service",
    );
    const region = selector.region ?? (await this.regionFor(principal, selector));
    return {
      ...found,
      resource: cloudResource({
        provider: "aws",
        accountId: selector.accountId ?? (await this.accountIdFor(principal, selector)),
        region,
        service: "ecs",
        resourceType: "service",
        resourceId: found.service,
        ...(found.arn ? { resourceArn: found.arn } : {}),
      }),
    };
  }

  async listRepositories(principal: Principal, selector: AwsSelector): Promise<EcrRepository[]> {
    const opened = await this.open(principal, selector, AWS_SCOPES.ECR_READ, { region: true });
    return (await this.deps.plane.listEcrRepositories(opened.creds, opened.region!)).data;
  }

  async getRepository(principal: Principal, selector: AwsSelector, name: string): Promise<EcrRepository & { resource: CloudResourceReference }> {
    const repos = await this.listRepositories(principal, selector);
    const found = resolveUnique(
      repos.map((item) => ({ ...item, id: item.repositoryName, name: item.repositoryName })),
      name,
      "ECR repository",
    );
    return {
      ...found,
      resource: cloudResource({
        provider: "aws",
        accountId: await this.accountIdFor(principal, selector),
        region: await this.regionFor(principal, selector),
        service: "ecr",
        resourceType: "repository",
        resourceId: found.repositoryName,
        ...(found.repositoryArn ? { resourceArn: found.repositoryArn } : {}),
      }),
    };
  }

  async listBuckets(principal: Principal, selector: AwsSelector): Promise<S3Bucket[]> {
    const opened = await this.open(principal, selector, AWS_SCOPES.S3_READ);
    return (await this.deps.plane.listS3Buckets(opened.creds, opened.account.partition)).data;
  }

  async getBucket(principal: Principal, selector: AwsSelector, name: string): Promise<S3Bucket & { resource: CloudResourceReference }> {
    const buckets = await this.listBuckets(principal, selector);
    const found = resolveUnique(
      buckets.map((item) => ({ ...item, id: item.name, name: item.name })),
      name,
      "S3 bucket",
    );
    const opened = await this.open(principal, selector, AWS_SCOPES.S3_READ);
    const region = await this.deps.plane.getS3BucketRegion(opened.creds, opened.account.partition, found.name);
    const bucket = { ...found, region: region.data };
    return {
      ...bucket,
      resource: cloudResource({
        provider: "aws",
        accountId: opened.account.accountId,
        region: region.data,
        service: "s3",
        resourceType: "bucket",
        resourceId: found.name,
      }),
    };
  }

  async listMetrics(principal: Principal, selector: AwsSelector, namespace: string) {
    assertMetricNamespace(namespace);
    const opened = await this.open(principal, selector, AWS_SCOPES.CLOUDWATCH_READ, { region: true });
    return (await this.deps.plane.listMetrics(opened.creds, opened.region!, namespace)).data;
  }

  async getMetric(principal: Principal, selector: AwsSelector, query: MetricQuery) {
    const validated = validateMetricQuery(query);
    const opened = await this.open(principal, selector, AWS_SCOPES.CLOUDWATCH_READ, { region: true });
    const result = await this.deps.plane.getMetric(opened.creds, opened.region!, validated);
    return {
      namespace: validated.namespace,
      metricName: validated.metricName,
      region: opened.region,
      accountId: opened.account.accountId,
      datapoints: result.data.slice(0, 500),
      ...(result.requestId ? { requestId: result.requestId } : {}),
      consistency: CLOUD_CONSISTENCY.OBSERVED,
    };
  }

  async listZones(principal: Principal, selector: AwsSelector): Promise<HostedZone[]> {
    const opened = await this.open(principal, selector, AWS_SCOPES.ROUTE53_READ);
    return (await this.deps.plane.listHostedZones(opened.creds, opened.account.partition)).data;
  }

  async getZone(principal: Principal, selector: AwsSelector, zone: string): Promise<HostedZone & { resource: CloudResourceReference }> {
    const zones = await this.listZones(principal, selector);
    const found = resolveUnique(
      zones.map((item) => ({ ...item, id: item.id, name: item.name.replace(/\.$/u, "") })),
      zone.replace(/\.$/u, ""),
      "Route 53 zone",
    );
    return {
      ...found,
      resource: cloudResource({
        provider: "aws",
        accountId: await this.accountIdFor(principal, selector),
        service: "route53",
        resourceType: "hosted-zone",
        resourceId: found.id,
      }),
    };
  }

  async listRecords(principal: Principal, selector: AwsSelector, zone: string) {
    const found = await this.getZone(principal, selector, zone);
    const opened = await this.open(principal, selector, AWS_SCOPES.ROUTE53_READ);
    const records = await this.deps.plane.listDnsRecords(opened.creds, opened.account.partition, found.id);
    return { zoneId: found.id, records: records.data };
  }

  async listStacks(principal: Principal, selector: AwsSelector): Promise<CfStack[]> {
    const opened = await this.open(principal, selector, AWS_SCOPES.CLOUDFORMATION_READ, { region: true });
    return (await this.deps.plane.listStacks(opened.creds, opened.region!)).data;
  }

  async getStack(principal: Principal, selector: AwsSelector, stackName: string): Promise<CfStack & { resource: CloudResourceReference }> {
    const stacks = await this.listStacks(principal, selector);
    const known = resolveUnique(
      stacks.map((item) => ({ ...item, id: item.stackName, name: item.stackName })),
      stackName,
      "CloudFormation stack",
    );
    const opened = await this.open(principal, selector, AWS_SCOPES.CLOUDFORMATION_READ, { region: true });
    const detail = await this.deps.plane.getStack(opened.creds, opened.region!, known.stackName);
    return {
      ...detail.data,
      resource: cloudResource({
        provider: "aws",
        accountId: opened.account.accountId,
        region: opened.region,
        service: "cloudformation",
        resourceType: "stack",
        resourceId: known.stackName,
        ...(detail.data.stackId ? { resourceArn: detail.data.stackId } : {}),
      }),
    };
  }

  async healthSummary(principal: Principal, selector: AwsSelector) {
    const opened = await this.open(principal, selector, AWS_SCOPES.HEALTH_READ, { region: true });
    const identity = await this.deps.plane.getCallerIdentity(opened.creds, opened.account.partition);
    const sources = [
      await this.signal("ec2.DescribeInstances", AWS_SCOPES.EC2_READ, opened, () =>
        this.deps.plane.listEc2Instances(opened.creds, opened.region!).then((r) => r.data.length),
      ),
      await this.signal("ecs.ListClusters", AWS_SCOPES.ECS_READ, opened, () =>
        this.deps.plane.listEcsClusters(opened.creds, opened.region!).then((r) => r.data.length),
      ),
      await this.signal("ecr.DescribeRepositories", AWS_SCOPES.ECR_READ, opened, () =>
        this.deps.plane.listEcrRepositories(opened.creds, opened.region!).then((r) => r.data.length),
      ),
      await this.signal("s3.ListBuckets", AWS_SCOPES.S3_READ, opened, () =>
        this.deps.plane.listS3Buckets(opened.creds, opened.account.partition).then((r) => r.data.length),
      ),
      await this.signal("route53.ListHostedZones", AWS_SCOPES.ROUTE53_READ, opened, () =>
        this.deps.plane.listHostedZones(opened.creds, opened.account.partition).then((r) => r.data.length),
      ),
      await this.signal("cloudformation.ListStacks", AWS_SCOPES.CLOUDFORMATION_READ, opened, () =>
        this.deps.plane.listStacks(opened.creds, opened.region!).then((r) => r.data.length),
      ),
    ];
    return {
      accountId: opened.account.accountId,
      region: opened.region,
      callerIdentity: identity.data,
      sources,
      ...(identity.requestId ? { requestId: identity.requestId } : {}),
      consistency: CLOUD_CONSISTENCY.OBSERVED,
    };
  }

  async describeBoundService(
    principal: Principal,
    bound: { connectionId: string; accountId: string; region: string; cluster: string; service: string },
  ): Promise<EcsServiceDetail> {
    const opened = await this.bound(principal, bound);
    return (await this.deps.plane.describeEcsService(opened.creds, opened.region!, bound.cluster, bound.service)).data;
  }

  /** Service-deployment history for one bound service. Does not change ECS. */
  async listBoundServiceDeployments(
    principal: Principal,
    bound: { connectionId: string; accountId: string; region: string; cluster: string; service: string },
  ): Promise<EcsServiceDeployment[]> {
    const opened = await this.bound(principal, bound);
    return (await this.deps.plane.listEcsServiceDeployments(opened.creds, opened.region!, bound.cluster, bound.service)).data;
  }

  async describeTaskDefinition(
    principal: Principal,
    bound: { connectionId: string; accountId: string; region: string },
    taskDefinition: string,
  ): Promise<EcsTaskDefinition> {
    const opened = await this.bound(principal, bound);
    return (await this.deps.plane.describeTaskDefinition(opened.creds, opened.region!, taskDefinition)).data;
  }

  async describeImage(
    principal: Principal,
    bound: { connectionId: string; accountId: string; region: string },
    repositoryName: string,
    imageDigest: string,
  ): Promise<EcrImage> {
    const opened = await this.bound(principal, bound, AWS_SCOPES.ECR_READ);
    return (await this.deps.plane.describeImage(opened.creds, opened.region!, repositoryName, imageDigest)).data;
  }

  /** ECS UpdateService restricted to the task definition. Not retried. */
  async updateBoundTaskDefinition(
    principal: Principal,
    bound: { connectionId: string; accountId: string; region: string; cluster: string; service: string; taskDefinition: string },
  ): Promise<{ requestId?: string }> {
    const opened = await this.bound(principal, bound);
    const result = await this.deps.plane.updateServiceTaskDefinition(opened.creds, opened.region!, {
      cluster: bound.cluster,
      service: bound.service,
      taskDefinition: bound.taskDefinition,
    });
    return { ...(result.requestId ? { requestId: result.requestId } : {}) };
  }

  private async bound(
    principal: Principal,
    bound: { connectionId: string; accountId: string; region: string },
    scope: AwsScope = AWS_SCOPES.ECS_READ,
  ): Promise<Opened> {
    return this.open(
      principal,
      { connectionId: bound.connectionId, accountId: bound.accountId, region: bound.region },
      scope,
      { region: true },
    );
  }

  private async signal(
    source: string,
    scope: AwsScope,
    opened: Opened,
    fn: () => Promise<number>,
  ): Promise<{ source: string; status: "ok" | "unavailable"; count?: number; code?: string }> {
    if (!opened.connection.scopes.includes(scope)) {
      return { source, status: "unavailable", code: "SCOPE_REQUIRED" };
    }
    try {
      return { source, status: "ok", count: await fn() };
    } catch (error) {
      if (error instanceof AppError && (error.code === "SCOPE_REQUIRED" || error.code === "FORBIDDEN")) {
        return { source, status: "unavailable", code: error.code };
      }
      throw error;
    }
  }

  private async resolveCluster(opened: Opened, cluster?: string): Promise<string> {
    const clusters = (await this.deps.plane.listEcsClusters(opened.creds, opened.region!)).data;
    if (!cluster) {
      if (clusters.length === 1) return clusters[0]!.name;
      throw Errors.requiresInput("ECS cluster is required", { clusters: clusters.map((item) => item.name) });
    }
    const found = resolveUnique(
      clusters.map((item) => ({ id: item.name, name: item.name })),
      cluster,
      "ECS cluster",
    );
    return found.name;
  }

  private async regionFor(principal: Principal, selector: AwsSelector): Promise<string> {
    const connection = await this.resolveConnection(principal, selector);
    return resolveRegion(accountOf(connection).allowedRegions, selector.region);
  }

  private async accountIdFor(principal: Principal, selector: AwsSelector): Promise<string> {
    const connection = await this.resolveConnection(principal, selector);
    return resolveApprovedAccount(accountOf(connection), selector.accountId);
  }

  private async open(
    principal: Principal,
    selector: AwsSelector,
    scope: AwsScope,
    opts: { region?: boolean } = {},
  ): Promise<Opened> {
    const permission = scope as Parameters<AuthorizationService["requirePermission"]>[1];
    this.authz.requirePermission(principal, permission);
    const connection = await this.resolveConnection(principal, selector);
    if (!connection.scopes.includes(scope)) throw Errors.scopeRequired([scope]);
    const account = accountOf(connection);
    resolveApprovedAccount(account, selector.accountId);
    resolveApprovedRole(account, selector.roleArn);
    const region = opts.region ? resolveRegion(account.allowedRegions, selector.region) : undefined;
    const externalId = await this.deps.connections.getAccessToken(connection.id, principal.organizationId);
    const creds = await this.broker.get({
      connectionId: connection.id,
      account,
      externalId,
      ...(selector.roleArn ? { requestedRoleArn: selector.roleArn } : {}),
      ...(selector.accountId ? { requestedAccountId: selector.accountId } : {}),
    });
    return { connection, account, creds, ...(region ? { region } : {}) };
  }

  private async requireConnection(principal: Principal, connectionId: string): Promise<Connection> {
    const connection = await this.deps.connections.getConnection(connectionId, principal.organizationId);
    if (!connection || connection.providerId !== AWS_PROVIDER_ID) {
      throw Errors.notFound("AWS connection not found");
    }
    if (connection.status !== ConnectionStatus.CONNECTED) {
      if (
        connection.status === ConnectionStatus.REVOKED ||
        connection.status === ConnectionStatus.EXPIRED ||
        connection.status === ConnectionStatus.REAUTH_REQUIRED
      ) {
        throw Errors.connectionRevoked(`AWS connection is ${connection.status}`);
      }
      throw Errors.connectionRequired(AWS_PROVIDER_ID, `AWS connection is ${connection.status}`);
    }
    return connection;
  }

  private async resolveConnection(principal: Principal, selector: AwsSelector): Promise<Connection> {
    if (selector.connectionId) return this.requireConnection(principal, selector.connectionId);
    const conns = (await this.deps.connections.listAccounts(principal.organizationId, AWS_PROVIDER_ID)).filter(
      (connection) => connection.status === ConnectionStatus.CONNECTED,
    );
    if (conns.length === 0) throw Errors.connectionRequired(AWS_PROVIDER_ID, "No connected AWS account");
    if (conns.length > 1) {
      throw Errors.requiresInput("Multiple AWS connections exist; specify connectionId", {
        connectionIds: conns.map((connection) => connection.id),
      });
    }
    return conns[0]!;
  }
}

function accountOf(connection: Connection): AwsAccountContext {
  const account = connection.account as AwsAccountContext | undefined;
  if (!account?.roleArn || !account.accountId) throw Errors.validation("AWS connection is missing its approved role");
  return account;
}
