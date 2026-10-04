import type {
  AwsCallerIdentity,
  AwsTemporaryCredentials,
  CfStack,
  DnsRecord,
  Ec2Instance,
  EcrRepository,
  EcsCluster,
  EcsService,
  EcsServiceDetail,
  EcsServiceDeployment,
  EcsTaskDefinition,
  EcsTaskDefinitionUpdate,
  EcrImage,
  HostedZone,
  MetricDatapoint,
  MetricQuery,
  MetricSeries,
  S3Bucket,
} from "./types.js";

export interface AssumeRoleInput {
  readonly roleArn: string;
  /** Omitted only for the confused-deputy probe. Production reads always send it. */
  readonly externalId?: string;
  readonly sessionName: string;
  readonly durationSeconds: number;
}

export interface AwsResult<T> {
  readonly data: T;
  readonly requestId?: string;
}

/**
 * Typed AWS control plane. There is no `request(url)` method.
 * Production uses the AWS SDK against fixed service endpoints.
 * Tests supply a fake. Tool input cannot select an endpoint.
 */
export interface AwsControlPlane {
  assumeRole(input: AssumeRoleInput): Promise<AwsTemporaryCredentials>;
  getCallerIdentity(creds: AwsTemporaryCredentials, partition: string): Promise<AwsResult<AwsCallerIdentity>>;
  listEc2Instances(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<Ec2Instance[]>>;
  listEcsClusters(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<EcsCluster[]>>;
  listEcsServices(creds: AwsTemporaryCredentials, region: string, cluster: string): Promise<AwsResult<EcsService[]>>;
  listEcrRepositories(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<EcrRepository[]>>;
  listS3Buckets(creds: AwsTemporaryCredentials, partition: string): Promise<AwsResult<S3Bucket[]>>;
  getS3BucketRegion(creds: AwsTemporaryCredentials, partition: string, bucket: string): Promise<AwsResult<string>>;
  listMetrics(creds: AwsTemporaryCredentials, region: string, namespace: string): Promise<AwsResult<MetricSeries[]>>;
  getMetric(creds: AwsTemporaryCredentials, region: string, query: MetricQuery): Promise<AwsResult<MetricDatapoint[]>>;
  listHostedZones(creds: AwsTemporaryCredentials, partition: string): Promise<AwsResult<HostedZone[]>>;
  listDnsRecords(creds: AwsTemporaryCredentials, partition: string, zoneId: string): Promise<AwsResult<DnsRecord[]>>;
  listStacks(creds: AwsTemporaryCredentials, region: string): Promise<AwsResult<CfStack[]>>;
  getStack(creds: AwsTemporaryCredentials, region: string, stackName: string): Promise<AwsResult<CfStack>>;
  /** Exact service read used to verify a deployment. Not an arbitrary ECS query. */
  describeEcsService(creds: AwsTemporaryCredentials, region: string, cluster: string, service: string): Promise<AwsResult<EcsServiceDetail>>;
  /** Bounded read of ECS service-deployment history for one bound service. Not a query API. */
  listEcsServiceDeployments(
    creds: AwsTemporaryCredentials,
    region: string,
    cluster: string,
    service: string,
  ): Promise<AwsResult<EcsServiceDeployment[]>>;
  describeTaskDefinition(creds: AwsTemporaryCredentials, region: string, taskDefinition: string): Promise<AwsResult<EcsTaskDefinition>>;
  describeImage(creds: AwsTemporaryCredentials, region: string, repositoryName: string, imageDigest: string): Promise<AwsResult<EcrImage>>;
  /**
   * Change the service task definition and nothing else.
   * maxAttempts is 1. The returned metadata is not a success verdict.
   */
  updateServiceTaskDefinition(
    creds: AwsTemporaryCredentials,
    region: string,
    input: EcsTaskDefinitionUpdate,
  ): Promise<AwsResult<{ readonly acknowledged: true }>>;
}
