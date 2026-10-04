export const DEPLOYMENT_PROVIDER = "aws_ecs" as const;

export type DeploymentEnvironment = "staging" | "production";

export const DeploymentStatus = {
  PLAN_CREATED: "PLAN_CREATED",
  APPROVAL_REQUIRED: "APPROVAL_REQUIRED",
  APPROVED: "APPROVED",
  EXECUTING: "EXECUTING",
  PENDING_VERIFICATION: "PENDING_VERIFICATION",
  DEPLOYED: "DEPLOYED",
  VERIFICATION_FAILED: "VERIFICATION_FAILED",
  BLOCKED: "BLOCKED",
  CONFLICT: "CONFLICT",
  FAILED: "FAILED",
} as const;
export type DeploymentStatus = (typeof DeploymentStatus)[keyof typeof DeploymentStatus];

export interface DeploymentBinding {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly provider: typeof DEPLOYMENT_PROVIDER;
  readonly environment: DeploymentEnvironment;
  readonly githubConnectionId: string;
  readonly githubRepositoryId: string;
  readonly githubRepositoryFullName: string;
  readonly githubInstallationId: string;
  readonly awsConnectionId: string;
  readonly awsAccountId: string;
  readonly awsRegion: string;
  readonly ecsClusterArn: string;
  readonly ecsServiceArn: string;
  readonly ecrRepositoryArn: string;
  readonly taskDefinitionFamily: string;
  readonly containerName: string;
  readonly active: boolean;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DeploymentVerification {
  readonly rollout: string;
  readonly taskDefinitionVerified: boolean;
  readonly runningTasksVerified: boolean;
}

export interface DeploymentRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly bindingId: string;
  readonly actorId: string;
  readonly status: DeploymentStatus;
  readonly environment: DeploymentEnvironment;
  readonly commitSha: string;
  readonly workflowRunId?: string;
  readonly currentTaskDefinition: string;
  readonly targetTaskDefinition: string;
  readonly targetImageDigest: string;
  readonly awsAccountId: string;
  readonly awsRegion: string;
  readonly ecsClusterArn: string;
  readonly ecsServiceArn: string;
  readonly approvalId?: string;
  readonly idempotencyKey: string;
  readonly verification?: DeploymentVerification;
  readonly failureCode?: string;
  readonly failureReason?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly createdAt: string;
}

export interface DeploymentApproval {
  readonly bindingId: string;
  readonly commitSha: string;
  readonly workflowRunId?: number;
  readonly awsAccountId: string;
  readonly awsRegion: string;
  readonly ecsClusterArn: string;
  readonly ecsServiceArn: string;
  readonly currentTaskDefinitionArn: string;
  readonly targetTaskDefinitionArn: string;
  readonly targetImageDigest: string;
  readonly environment: DeploymentEnvironment;
  readonly risk: "HIGH";
}

export interface EcsServiceSnapshot {
  readonly name: string;
  readonly arn: string;
  readonly taskDefinitionArn?: string;
  readonly desiredCount?: number;
  readonly runningCount?: number;
  readonly pendingCount?: number;
  readonly status?: string;
  readonly deployments: readonly {
    readonly taskDefinition?: string;
    readonly rolloutState?: string;
    readonly status?: string;
    readonly desiredCount?: number;
    readonly runningCount?: number;
    readonly pendingCount?: number;
  }[];
  readonly circuitBreaker?: { readonly enable: boolean; readonly rollback: boolean };
}

export interface TaskDefinitionSnapshot {
  readonly taskDefinitionArn: string;
  readonly family: string;
  readonly revision: number;
  readonly status: string;
  readonly containers: readonly { readonly name: string; readonly image: string }[];
}
