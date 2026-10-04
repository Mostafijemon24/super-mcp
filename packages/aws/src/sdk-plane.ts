import { CloudFormationClient, DescribeStacksCommand, ListStacksCommand } from "@aws-sdk/client-cloudformation";
import { CloudWatchClient, GetMetricStatisticsCommand, ListMetricsCommand } from "@aws-sdk/client-cloudwatch";
import { DescribeInstancesCommand, EC2Client } from "@aws-sdk/client-ec2";
import { DescribeImagesCommand, DescribeRepositoriesCommand, ECRClient } from "@aws-sdk/client-ecr";
import {
  DescribeClustersCommand,
  DescribeServiceDeploymentsCommand,
  DescribeServicesCommand,
  DescribeTaskDefinitionCommand,
  ECSClient,
  ListClustersCommand,
  ListServiceDeploymentsCommand,
  ListServicesCommand,
  UpdateServiceCommand,
} from "@aws-sdk/client-ecs";
import { ListHostedZonesCommand, ListResourceRecordSetsCommand, Route53Client } from "@aws-sdk/client-route-53";
import { GetBucketLocationCommand, ListBucketsCommand, S3Client } from "@aws-sdk/client-s3";
import { AssumeRoleCommand, GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { collectPages } from "@super-mcp/cloud";
import { Errors } from "@super-mcp/core";
import { ecsTaskDefinitionUpdateInput } from "./ecs-deploy.js";
import { mapAwsSdkError } from "./errors.js";
import { parseRoleArn } from "./identity.js";
import type { AssumeRoleInput, AwsControlPlane, AwsResult } from "./plane.js";
import { assertKnownRegion, globalSigningRegion } from "./regions.js";
import type {
  AwsCallerIdentity,
  AwsTemporaryCredentials,
  CfStack,
  DnsRecord,
  Ec2Instance,
  EcrImage,
  EcrRepository,
  EcsCluster,
  EcsService,
  EcsServiceDetail,
  EcsServiceDeployment,
  EcsTaskDefinition,
  EcsTaskDefinitionUpdate,
  HostedZone,
  MetricDatapoint,
  MetricQuery,
  MetricSeries,
  S3Bucket,
} from "./types.js";

export interface SdkPlaneOptions {
  readonly platformAccessKeyId: string;
  readonly platformSecretAccessKey: string;
  readonly platformSessionToken?: string;
  /** Rejected. Provider endpoints are fixed by the AWS SDK. */
  readonly endpoint?: string;
}

/**
 * AWS SDK control plane. Endpoints come from the SDK's regional tables.
 * Tool input cannot override them. maxAttempts is 2 so retries stay bounded.
 * This module never spawns a shell.
 */
export function createSdkAwsControlPlane(options: SdkPlaneOptions): AwsControlPlane {
  if (options.endpoint) throw Errors.validation("AWS endpoint cannot be overridden");
  if (!options.platformAccessKeyId || !options.platformSecretAccessKey) {
    throw Errors.validation("AWS platform credentials are required");
  }
  return new SdkAwsControlPlane(options);
}

class SdkAwsControlPlane implements AwsControlPlane {
  constructor(private readonly options: SdkPlaneOptions) {}

  private platform() {
    return {
      accessKeyId: this.options.platformAccessKeyId,
      secretAccessKey: this.options.platformSecretAccessKey,
      ...(this.options.platformSessionToken ? { sessionToken: this.options.platformSessionToken } : {}),
    };
  }

  private temporary(creds: AwsTemporaryCredentials) {
    return {
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      sessionToken: creds.sessionToken,
    };
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw mapAwsSdkError(error);
    }
  }

  async assumeRole(input: AssumeRoleInput): Promise<AwsTemporaryCredentials> {
    const role = parseRoleArn(input.roleArn);
    const client = new STSClient({
      region: globalSigningRegion(role.partition),
      credentials: this.platform(),
      maxAttempts: 2,
      customUserAgent: "super-mcp/phase13",
    });
    const out = await this.run(() =>
      client.send(
        new AssumeRoleCommand({
          RoleArn: role.arn,
          RoleSessionName: input.sessionName,
          DurationSeconds: input.durationSeconds,
          ...(input.externalId ? { ExternalId: input.externalId } : {}),
        }),
      ),
    );
    const creds = out.Credentials;
    if (!creds?.AccessKeyId || !creds.SecretAccessKey || !creds.SessionToken || !creds.Expiration) {
      throw Errors.providerUnavailable("AWS STS did not return temporary credentials");
    }
    return {
      accessKeyId: creds.AccessKeyId,
      secretAccessKey: creds.SecretAccessKey,
      sessionToken: creds.SessionToken,
      expirationEpoch: Math.floor(creds.Expiration.getTime() / 1000),
    };
  }

  async getCallerIdentity(creds: AwsTemporaryCredentials, partition: string): Promise<AwsResult<AwsCallerIdentity>> {
    const client = new STSClient({
      region: globalSigningRegion(partition),
      credentials: this.temporary(creds),
      maxAttempts: 2,
      customUserAgent: "super-mcp/phase13",
    });
    const out = await this.run(() => client.send(new GetCallerIdentityCommand({})));
    return {
      data: { accountId: out.Account ?? "", arn: out.Arn ?? "", userId: out.UserId ?? "" },
      ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}),
    };
  }

  async listEc2Instances(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<Ec2Instance[]>> {
    const client = new EC2Client({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    let requestId: string | undefined;
    const instances = await collectPages<Ec2Instance>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new DescribeInstancesCommand({ MaxResults: 100, ...(cursor ? { NextToken: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        const items = (out.Reservations ?? []).flatMap((reservation) => reservation.Instances ?? []).map(mapInstance).filter((item) => item.instanceId);
        return { items, ...(out.NextToken ? { nextCursor: out.NextToken } : {}) };
      },
    });
    return { data: instances, ...(requestId ? { requestId } : {}) };
  }

  async listEcsClusters(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<EcsCluster[]>> {
    const client = new ECSClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    let requestId: string | undefined;
    const arns = await collectPages<string>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new ListClustersCommand({ maxResults: 100, ...(cursor ? { nextToken: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        return { items: out.clusterArns ?? [], ...(out.nextToken ? { nextCursor: out.nextToken } : {}) };
      },
    });
    const clusters: EcsCluster[] = [];
    for (const group of chunk(arns, 100)) {
      const out = await this.run(() => client.send(new DescribeClustersCommand({ clusters: group })));
      requestId = out.$metadata.requestId ?? requestId;
      for (const cluster of out.clusters ?? []) {
        clusters.push({
          name: cluster.clusterName ?? cluster.clusterArn ?? "",
          ...(cluster.clusterArn ? { arn: cluster.clusterArn } : {}),
          ...(cluster.status ? { status: cluster.status } : {}),
          ...(cluster.runningTasksCount !== undefined ? { runningTasksCount: cluster.runningTasksCount } : {}),
          ...(cluster.activeServicesCount !== undefined ? { activeServicesCount: cluster.activeServicesCount } : {}),
        });
      }
    }
    return { data: clusters.filter((item) => item.name).slice(0, 500), ...(requestId ? { requestId } : {}) };
  }

  async listEcsServices(creds: AwsTemporaryCredentials, region: string, cluster: string): Promise<AwsResult<EcsService[]>> {
    const client = new ECSClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    let requestId: string | undefined;
    const arns = await collectPages<string>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new ListServicesCommand({ cluster, maxResults: 100, ...(cursor ? { nextToken: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        return { items: out.serviceArns ?? [], ...(out.nextToken ? { nextCursor: out.nextToken } : {}) };
      },
    });
    const services: EcsService[] = [];
    for (const group of chunk(arns, 10)) {
      const out = await this.run(() => client.send(new DescribeServicesCommand({ cluster, services: group })));
      requestId = out.$metadata.requestId ?? requestId;
      for (const service of out.services ?? []) {
        services.push({
          cluster,
          service: service.serviceName ?? "",
          ...(service.serviceArn ? { arn: service.serviceArn } : {}),
          ...(service.desiredCount !== undefined ? { desiredCount: service.desiredCount } : {}),
          ...(service.runningCount !== undefined ? { runningCount: service.runningCount } : {}),
          ...(service.pendingCount !== undefined ? { pendingCount: service.pendingCount } : {}),
          ...(service.status ? { status: service.status } : {}),
          ...(service.taskDefinition ? { taskDefinition: service.taskDefinition } : {}),
          ...(service.launchType ? { launchType: service.launchType } : {}),
        });
      }
    }
    return { data: services.filter((item) => item.service).slice(0, 500), ...(requestId ? { requestId } : {}) };
  }

  async listEcrRepositories(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<EcrRepository[]>> {
    const client = new ECRClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    let requestId: string | undefined;
    const repositories = await collectPages<EcrRepository>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new DescribeRepositoriesCommand({ maxResults: 100, ...(cursor ? { nextToken: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        const items = (out.repositories ?? []).map((repo) => ({
          repositoryName: repo.repositoryName ?? "",
          ...(repo.repositoryArn ? { repositoryArn: repo.repositoryArn } : {}),
          ...(repo.repositoryUri ? { repositoryUri: repo.repositoryUri } : {}),
          ...(repo.createdAt ? { createdAt: repo.createdAt.toISOString() } : {}),
          ...(repo.imageScanningConfiguration?.scanOnPush !== undefined
            ? { scanOnPush: repo.imageScanningConfiguration.scanOnPush }
            : {}),
        }));
        return { items: items.filter((item) => item.repositoryName), ...(out.nextToken ? { nextCursor: out.nextToken } : {}) };
      },
    });
    return { data: repositories, ...(requestId ? { requestId } : {}) };
  }

  async listS3Buckets(creds: AwsTemporaryCredentials, partition: string): Promise<AwsResult<S3Bucket[]>> {
    const client = new S3Client({
      region: globalSigningRegion(partition),
      credentials: this.temporary(creds),
      maxAttempts: 2,
      followRegionRedirects: false,
    });
    let requestId: string | undefined;
    const buckets = await collectPages<S3Bucket>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new ListBucketsCommand({ MaxBuckets: 100, ...(cursor ? { ContinuationToken: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        const items = (out.Buckets ?? []).map((bucket) => ({
          name: bucket.Name ?? "",
          ...(bucket.CreationDate ? { creationDate: bucket.CreationDate.toISOString() } : {}),
        }));
        return { items: items.filter((item) => item.name), ...(out.ContinuationToken ? { nextCursor: out.ContinuationToken } : {}) };
      },
    });
    return { data: buckets, ...(requestId ? { requestId } : {}) };
  }

  async getS3BucketRegion(creds: AwsTemporaryCredentials, partition: string, bucket: string): Promise<AwsResult<string>> {
    const client = new S3Client({
      region: globalSigningRegion(partition),
      credentials: this.temporary(creds),
      maxAttempts: 2,
      followRegionRedirects: false,
    });
    const out = await this.run(() => client.send(new GetBucketLocationCommand({ Bucket: bucket })));
    return {
      data: normalizeBucketRegion(out.LocationConstraint),
      ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}),
    };
  }

  async listMetrics(creds: AwsTemporaryCredentials, region: string, namespace: string): Promise<AwsResult<MetricSeries[]>> {
    const client = new CloudWatchClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    let requestId: string | undefined;
    const metrics = await collectPages<MetricSeries>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new ListMetricsCommand({ Namespace: namespace, ...(cursor ? { NextToken: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        const items = (out.Metrics ?? []).map((metric) => ({
          namespace: metric.Namespace ?? namespace,
          metricName: metric.MetricName ?? "",
          dimensions: (metric.Dimensions ?? []).slice(0, 10).map((dimension) => ({
            name: dimension.Name ?? "",
            value: dimension.Value ?? "",
          })),
        }));
        return { items: items.filter((item) => item.metricName), ...(out.NextToken ? { nextCursor: out.NextToken } : {}) };
      },
    });
    return { data: metrics, ...(requestId ? { requestId } : {}) };
  }

  async getMetric(creds: AwsTemporaryCredentials, region: string, query: MetricQuery): Promise<AwsResult<MetricDatapoint[]>> {
    const client = new CloudWatchClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    const out = await this.run(() =>
      client.send(
        new GetMetricStatisticsCommand({
          Namespace: query.namespace,
          MetricName: query.metricName,
          StartTime: new Date(query.startTime),
          EndTime: new Date(query.endTime),
          Period: query.periodSeconds,
          Statistics: [query.statistic],
          ...(query.dimensions && query.dimensions.length > 0
            ? { Dimensions: query.dimensions.map((dimension) => ({ Name: dimension.name, Value: dimension.value })) }
            : {}),
        }),
      ),
    );
    const datapoints = (out.Datapoints ?? [])
      .map((point) => {
        const value = statisticValue(point, query.statistic);
        return {
          timestamp: point.Timestamp?.toISOString() ?? "",
          ...(value !== undefined ? { value } : {}),
          ...(point.Unit ? { unit: point.Unit } : {}),
        };
      })
      .filter((point) => point.timestamp)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      .slice(0, 500);
    return { data: datapoints, ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}) };
  }

  async listHostedZones(creds: AwsTemporaryCredentials, partition: string): Promise<AwsResult<HostedZone[]>> {
    const client = new Route53Client({ region: globalSigningRegion(partition), credentials: this.temporary(creds), maxAttempts: 2 });
    let requestId: string | undefined;
    const zones = await collectPages<HostedZone>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new ListHostedZonesCommand({ MaxItems: 100, ...(cursor ? { Marker: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        const items = (out.HostedZones ?? []).map((zone) => ({
          id: (zone.Id ?? "").replace(/^\/hostedzone\//u, ""),
          name: (zone.Name ?? "").replace(/\.$/u, ""),
          privateZone: Boolean(zone.Config?.PrivateZone),
          ...(zone.ResourceRecordSetCount !== undefined ? { recordCount: zone.ResourceRecordSetCount } : {}),
          ...(zone.CallerReference ? { callerReference: zone.CallerReference } : {}),
        }));
        return { items: items.filter((item) => item.id), ...(out.IsTruncated && out.NextMarker ? { nextCursor: out.NextMarker } : {}) };
      },
    });
    return { data: zones, ...(requestId ? { requestId } : {}) };
  }

  async listDnsRecords(creds: AwsTemporaryCredentials, partition: string, zoneId: string): Promise<AwsResult<DnsRecord[]>> {
    const client = new Route53Client({ region: globalSigningRegion(partition), credentials: this.temporary(creds), maxAttempts: 2 });
    const hostedZoneId = zoneId.startsWith("/hostedzone/") ? zoneId : `/hostedzone/${zoneId}`;
    let requestId: string | undefined;
    const records = await collectPages<DnsRecord>({
      load: async (cursor) => {
        const marker = cursor ? (JSON.parse(cursor) as { name: string; type: string }) : undefined;
        const out = await this.run(() =>
          client.send(
            new ListResourceRecordSetsCommand({
              HostedZoneId: hostedZoneId,
              MaxItems: 100,
              ...(marker ? { StartRecordName: marker.name, StartRecordType: marker.type as "A" } : {}),
            }),
          ),
        );
        requestId = out.$metadata.requestId ?? requestId;
        const items = (out.ResourceRecordSets ?? []).map((record) => ({
          name: record.Name ?? "",
          type: record.Type ?? "",
          ...(record.TTL !== undefined ? { ttl: record.TTL } : {}),
          values: (record.ResourceRecords ?? []).map((entry) => entry.Value ?? "").filter(Boolean).slice(0, 100),
        }));
        const next =
          out.IsTruncated && out.NextRecordName
            ? JSON.stringify({ name: out.NextRecordName, type: out.NextRecordType ?? "A" })
            : undefined;
        return { items, ...(next ? { nextCursor: next } : {}) };
      },
    });
    return { data: records, ...(requestId ? { requestId } : {}) };
  }

  async listStacks(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<CfStack[]>> {
    const client = new CloudFormationClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    let requestId: string | undefined;
    const stacks = await collectPages<CfStack>({
      load: async (cursor) => {
        const out = await this.run(() =>
          client.send(new ListStacksCommand({ ...(cursor ? { NextToken: cursor } : {}) })),
        );
        requestId = out.$metadata.requestId ?? requestId;
        const items = (out.StackSummaries ?? [])
          .filter((stack) => stack.StackStatus !== "DELETE_COMPLETE")
          .map((stack) => ({
            ...(stack.StackId ? { stackId: stack.StackId } : {}),
            stackName: stack.StackName ?? "",
            status: stack.StackStatus ?? "",
            ...(stack.StackStatusReason ? { statusReason: stack.StackStatusReason } : {}),
            ...(stack.CreationTime ? { createdAt: stack.CreationTime.toISOString() } : {}),
            ...(stack.LastUpdatedTime ? { updatedAt: stack.LastUpdatedTime.toISOString() } : {}),
            outputs: [],
          }));
        return { items: items.filter((item) => item.stackName), ...(out.NextToken ? { nextCursor: out.NextToken } : {}) };
      },
    });
    return { data: stacks, ...(requestId ? { requestId } : {}) };
  }

  async getStack(creds: AwsTemporaryCredentials, region: string, stackName: string): Promise<AwsResult<CfStack>> {
    const client = new CloudFormationClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    const out = await this.run(() => client.send(new DescribeStacksCommand({ StackName: stackName })));
    const stack = out.Stacks?.[0];
    if (!stack?.StackName) throw Errors.notFound("CloudFormation stack not found");
    return {
      data: {
        ...(stack.StackId ? { stackId: stack.StackId } : {}),
        stackName: stack.StackName,
        status: stack.StackStatus ?? "",
        ...(stack.StackStatusReason ? { statusReason: stack.StackStatusReason } : {}),
        ...(stack.CreationTime ? { createdAt: stack.CreationTime.toISOString() } : {}),
        ...(stack.LastUpdatedTime ? { updatedAt: stack.LastUpdatedTime.toISOString() } : {}),
        outputs: (stack.Outputs ?? []).map((output) => ({
          key: output.OutputKey ?? "",
          ...(output.Description ? { description: output.Description } : {}),
          ...(output.ExportName ? { exportName: output.ExportName } : {}),
        })).filter((output) => output.key),
      },
      ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}),
    };
  }

  async describeEcsService(
    creds: AwsTemporaryCredentials,
    region: string,
    cluster: string,
    service: string,
  ): Promise<AwsResult<EcsServiceDetail>> {
    const client = new ECSClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    const out = await this.run(() => client.send(new DescribeServicesCommand({ cluster, services: [service] })));
    const missing = (out.failures ?? []).some((failure) => failure.reason === "MISSING");
    const found = out.services?.[0];
    if (missing || !found?.serviceName) throw Errors.notFound("ECS service not found");
    const breaker = found.deploymentConfiguration?.deploymentCircuitBreaker;
    return {
      data: {
        cluster,
        service: found.serviceName,
        ...(found.serviceArn ? { arn: found.serviceArn } : {}),
        ...(found.desiredCount !== undefined ? { desiredCount: found.desiredCount } : {}),
        ...(found.runningCount !== undefined ? { runningCount: found.runningCount } : {}),
        ...(found.pendingCount !== undefined ? { pendingCount: found.pendingCount } : {}),
        ...(found.status ? { status: found.status } : {}),
        ...(found.taskDefinition ? { taskDefinition: found.taskDefinition } : {}),
        ...(found.launchType ? { launchType: found.launchType } : {}),
        deployments: (found.deployments ?? []).map((deployment) => ({
          ...(deployment.id ? { id: deployment.id } : {}),
          ...(deployment.status ? { status: deployment.status } : {}),
          ...(deployment.rolloutState ? { rolloutState: deployment.rolloutState } : {}),
          ...(deployment.rolloutStateReason ? { rolloutStateReason: deployment.rolloutStateReason } : {}),
          ...(deployment.taskDefinition ? { taskDefinition: deployment.taskDefinition } : {}),
          ...(deployment.desiredCount !== undefined ? { desiredCount: deployment.desiredCount } : {}),
          ...(deployment.runningCount !== undefined ? { runningCount: deployment.runningCount } : {}),
          ...(deployment.pendingCount !== undefined ? { pendingCount: deployment.pendingCount } : {}),
          ...(deployment.failedTasks !== undefined ? { failedTasks: deployment.failedTasks } : {}),
        })),
        ...(breaker ? { circuitBreaker: { enable: Boolean(breaker.enable), rollback: Boolean(breaker.rollback) } } : {}),
      },
      ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}),
    };
  }

  /**
   * One page of service-deployment history for the bound service.
   * Status strings are kept as AWS returned them, including rollback states.
   */
  async listEcsServiceDeployments(
    creds: AwsTemporaryCredentials,
    region: string,
    cluster: string,
    service: string,
  ): Promise<AwsResult<EcsServiceDeployment[]>> {
    const client = new ECSClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    const listed = await this.run(() =>
      client.send(new ListServiceDeploymentsCommand({ cluster, service, maxResults: 10 })),
    );
    const briefs = listed.serviceDeployments ?? [];
    const arns = briefs.map((item) => item.serviceDeploymentArn).filter((arn): arn is string => Boolean(arn)).slice(0, 10);
    if (arns.length === 0) {
      return {
        data: briefs.map((item) => ({
          ...(item.serviceDeploymentArn ? { arn: item.serviceDeploymentArn } : {}),
          ...(item.status ? { status: item.status } : {}),
          ...(item.statusReason ? { statusReason: item.statusReason } : {}),
          ...(item.targetServiceRevisionArn ? { targetServiceRevisionArn: item.targetServiceRevisionArn } : {}),
        })),
        ...(listed.$metadata.requestId ? { requestId: listed.$metadata.requestId } : {}),
      };
    }
    const described = await this.run(() => client.send(new DescribeServiceDeploymentsCommand({ serviceDeploymentArns: arns })));
    return {
      data: (described.serviceDeployments ?? []).map((item) => ({
        ...(item.serviceDeploymentArn ? { arn: item.serviceDeploymentArn } : {}),
        ...(item.status ? { status: item.status } : {}),
        ...(item.statusReason ? { statusReason: item.statusReason } : {}),
        ...(item.targetServiceRevision?.arn ? { targetServiceRevisionArn: item.targetServiceRevision.arn } : {}),
        ...(item.deploymentCircuitBreaker
          ? {
              circuitBreaker: {
                ...(item.deploymentCircuitBreaker.status ? { status: item.deploymentCircuitBreaker.status } : {}),
                ...(item.deploymentCircuitBreaker.failureCount !== undefined
                  ? { failureCount: item.deploymentCircuitBreaker.failureCount }
                  : {}),
                ...(item.deploymentCircuitBreaker.threshold !== undefined
                  ? { threshold: item.deploymentCircuitBreaker.threshold }
                  : {}),
              },
            }
          : {}),
        ...(item.rollback?.reason ? { rollbackReason: item.rollback.reason } : {}),
      })),
      ...(described.$metadata.requestId ? { requestId: described.$metadata.requestId } : {}),
    };
  }

  async describeTaskDefinition(
    creds: AwsTemporaryCredentials,
    region: string,
    taskDefinition: string,
  ): Promise<AwsResult<EcsTaskDefinition>> {
    const client = new ECSClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    const out = await this.run(() => client.send(new DescribeTaskDefinitionCommand({ taskDefinition })));
    const found = out.taskDefinition;
    if (!found?.taskDefinitionArn || !found.family) throw Errors.notFound("ECS task definition not found");
    return {
      data: {
        taskDefinitionArn: found.taskDefinitionArn,
        family: found.family,
        revision: found.revision ?? 0,
        status: found.status ?? "",
        containers: (found.containerDefinitions ?? [])
          .map((container) => ({ name: container.name ?? "", image: container.image ?? "" }))
          .filter((container) => container.name),
      },
      ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}),
    };
  }

  async describeImage(
    creds: AwsTemporaryCredentials,
    region: string,
    repositoryName: string,
    imageDigest: string,
  ): Promise<AwsResult<EcrImage>> {
    const client = new ECRClient({ region: assertKnownRegion(region), credentials: this.temporary(creds), maxAttempts: 2 });
    const out = await this.run(() =>
      client.send(new DescribeImagesCommand({ repositoryName, imageIds: [{ imageDigest }] })),
    );
    const image = out.imageDetails?.[0];
    if (!image?.imageDigest) throw Errors.notFound("ECR image not found");
    return {
      data: {
        repositoryName,
        imageDigest: image.imageDigest,
        imageTags: image.imageTags ?? [],
      },
      ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}),
    };
  }

  async updateServiceTaskDefinition(
    creds: AwsTemporaryCredentials,
    region: string,
    input: EcsTaskDefinitionUpdate,
  ): Promise<AwsResult<{ readonly acknowledged: true }>> {
    const update = ecsTaskDefinitionUpdateInput(input);
    const client = new ECSClient({
      region: assertKnownRegion(region),
      credentials: this.temporary(creds),
      maxAttempts: 1,
      customUserAgent: "super-mcp/phase14",
    });
    const out = await this.run(() =>
      client.send(
        new UpdateServiceCommand({
          cluster: update.cluster,
          service: update.service,
          taskDefinition: update.taskDefinition,
        }),
      ),
    );
    return { data: { acknowledged: true }, ...(out.$metadata.requestId ? { requestId: out.$metadata.requestId } : {}) };
  }
}

function mapInstance(instance: {
  InstanceId?: string;
  InstanceType?: string;
  State?: { Name?: string };
  Placement?: { AvailabilityZone?: string };
  PrivateIpAddress?: string;
  PublicIpAddress?: string;
  VpcId?: string;
  SubnetId?: string;
  SecurityGroups?: { GroupId?: string }[];
  LaunchTime?: Date;
  Tags?: { Key?: string; Value?: string }[];
}): Ec2Instance {
  const tags: Record<string, string> = {};
  for (const tag of instance.Tags ?? []) {
    if (tag.Key && tag.Value !== undefined) tags[tag.Key] = tag.Value;
  }
  return {
    instanceId: instance.InstanceId ?? "",
    ...(tags.Name ? { name: tags.Name } : {}),
    state: instance.State?.Name ?? "unknown",
    ...(instance.InstanceType ? { instanceType: instance.InstanceType } : {}),
    ...(instance.Placement?.AvailabilityZone ? { availabilityZone: instance.Placement.AvailabilityZone } : {}),
    ...(instance.PrivateIpAddress ? { privateIp: instance.PrivateIpAddress } : {}),
    ...(instance.PublicIpAddress ? { publicIp: instance.PublicIpAddress } : {}),
    ...(instance.VpcId ? { vpcId: instance.VpcId } : {}),
    ...(instance.SubnetId ? { subnetId: instance.SubnetId } : {}),
    securityGroups: (instance.SecurityGroups ?? []).map((group) => group.GroupId ?? "").filter(Boolean),
    ...(instance.LaunchTime ? { launchTime: instance.LaunchTime.toISOString() } : {}),
    tags,
  };
}

function normalizeBucketRegion(constraint: string | undefined): string {
  if (!constraint || constraint === "") return "us-east-1";
  if (constraint === "EU") return "eu-west-1";
  return constraint;
}

function statisticValue(
  point: { Average?: number; Sum?: number; Minimum?: number; Maximum?: number; SampleCount?: number },
  statistic: MetricQuery["statistic"],
): number | undefined {
  switch (statistic) {
    case "Average":
      return point.Average;
    case "Sum":
      return point.Sum;
    case "Minimum":
      return point.Minimum;
    case "Maximum":
      return point.Maximum;
    case "SampleCount":
      return point.SampleCount;
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
