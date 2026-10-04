import type { ConnectionAccount } from "@super-mcp/connections";
import type { TokenSet } from "@super-mcp/connections";
import type { AwsServiceName } from "./scopes.js";

/** Vault token. `accessToken` is the external ID — never a session secret. */
export interface AwsStoredToken extends TokenSet {
  readonly roleArn: string;
  readonly accountId: string;
  readonly partition: string;
  readonly allowedRegions: readonly string[];
  readonly allowedServices: readonly AwsServiceName[];
}

export interface AwsAccountContext extends ConnectionAccount {
  readonly roleArn: string;
  readonly partition: string;
  readonly allowedRegions: readonly string[];
  readonly allowedServices: readonly AwsServiceName[];
}

export interface AwsTemporaryCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken: string;
  readonly expirationEpoch: number;
}

export interface AwsCallerIdentity {
  readonly accountId: string;
  readonly arn: string;
  readonly userId: string;
}

export interface Ec2Instance {
  readonly instanceId: string;
  readonly name?: string;
  readonly state: string;
  readonly instanceType?: string;
  readonly availabilityZone?: string;
  readonly privateIp?: string;
  readonly publicIp?: string;
  readonly vpcId?: string;
  readonly subnetId?: string;
  readonly securityGroups: readonly string[];
  readonly launchTime?: string;
  readonly tags: Readonly<Record<string, string>>;
}

export interface EcsCluster {
  readonly name: string;
  readonly arn?: string;
  readonly status?: string;
  readonly runningTasksCount?: number;
  readonly activeServicesCount?: number;
}

export interface EcsService {
  readonly cluster: string;
  readonly service: string;
  readonly arn?: string;
  readonly desiredCount?: number;
  readonly runningCount?: number;
  readonly pendingCount?: number;
  readonly status?: string;
  readonly taskDefinition?: string;
  readonly launchType?: string;
}

export interface EcrRepository {
  readonly repositoryName: string;
  readonly repositoryArn?: string;
  readonly repositoryUri?: string;
  readonly createdAt?: string;
  readonly scanOnPush?: boolean;
}

export interface S3Bucket {
  readonly name: string;
  readonly creationDate?: string;
  readonly region?: string;
}

export interface MetricSeries {
  readonly namespace: string;
  readonly metricName: string;
  readonly dimensions: readonly { readonly name: string; readonly value: string }[];
}

export interface MetricDatapoint {
  readonly timestamp: string;
  readonly value?: number;
  readonly unit?: string;
}

export interface HostedZone {
  readonly id: string;
  readonly name: string;
  readonly privateZone: boolean;
  readonly recordCount?: number;
  readonly callerReference?: string;
}

export interface DnsRecord {
  readonly name: string;
  readonly type: string;
  readonly ttl?: number;
  readonly values: readonly string[];
}

export interface CfStack {
  readonly stackId?: string;
  readonly stackName: string;
  readonly status: string;
  readonly statusReason?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly outputs: readonly { readonly key: string; readonly description?: string; readonly exportName?: string }[];
}

export interface MetricQuery {
  readonly namespace: string;
  readonly metricName: string;
  readonly statistic: "Average" | "Sum" | "Minimum" | "Maximum" | "SampleCount";
  readonly periodSeconds: number;
  readonly startTime: string;
  readonly endTime: string;
  readonly dimensions?: readonly { readonly name: string; readonly value: string }[];
}

/** One ECS service deployment. Rollout is read; this phase never edits it. */
export interface EcsDeployment {
  readonly id?: string;
  readonly status?: string;
  readonly rolloutState?: string;
  readonly rolloutStateReason?: string;
  readonly taskDefinition?: string;
  readonly desiredCount?: number;
  readonly runningCount?: number;
  readonly pendingCount?: number;
  readonly failedTasks?: number;
}

export interface EcsServiceDetail extends EcsService {
  readonly deployments: readonly EcsDeployment[];
  readonly circuitBreaker?: { readonly enable: boolean; readonly rollback: boolean };
}

/** One ECS service-deployment history record. Status is stored as AWS returned it. */
export interface EcsServiceDeployment {
  readonly arn?: string;
  readonly status?: string;
  readonly statusReason?: string;
  readonly targetServiceRevisionArn?: string;
  readonly circuitBreaker?: { readonly status?: string; readonly failureCount?: number; readonly threshold?: number };
  readonly rollbackReason?: string;
}

export interface EcsContainerDefinition {
  readonly name: string;
  readonly image: string;
}

export interface EcsTaskDefinition {
  readonly taskDefinitionArn: string;
  readonly family: string;
  readonly revision: number;
  readonly status: string;
  readonly containers: readonly EcsContainerDefinition[];
}

export interface EcrImage {
  readonly repositoryName: string;
  readonly imageDigest: string;
  readonly imageTags: readonly string[];
}

/** The only ECS mutation Phase 14 may send. No other UpdateService fields exist. */
export interface EcsTaskDefinitionUpdate {
  readonly cluster: string;
  readonly service: string;
  readonly taskDefinition: string;
}
