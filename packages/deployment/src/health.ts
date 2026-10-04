import type { DeploymentBinding, DeploymentRecord, EcsServiceSnapshot, HealthEvidence, HealthStatus } from "./types.js";

/**
 * Service-deployment statuses exposed by the ECS API. STOP_IN_PROGRESS is
 * retained if a response includes it. These values are not collapsed into
 * FAILED.
 */
export const ECS_SERVICE_DEPLOYMENT_STATUSES = [
  "PENDING",
  "IN_PROGRESS",
  "SUCCESSFUL",
  "STOPPED",
  "STOP_REQUESTED",
  "STOP_IN_PROGRESS",
  "ROLLBACK_REQUESTED",
  "ROLLBACK_IN_PROGRESS",
  "ROLLBACK_SUCCESSFUL",
  "ROLLBACK_FAILED",
] as const;

const AWS_ROLLBACK_ACTIVE = new Set(["ROLLBACK_REQUESTED", "ROLLBACK_IN_PROGRESS"]);
const IN_PROGRESS = new Set(["PENDING", "IN_PROGRESS", "STOP_REQUESTED", "STOP_IN_PROGRESS", "ROLLBACK_REQUESTED", "ROLLBACK_IN_PROGRESS"]);

export interface EcsSignals {
  readonly serviceDeploymentStatus?: string;
  readonly rolloutState?: string;
  readonly rolloutStateReason?: string;
  readonly awsManaged?: "IN_PROGRESS" | "SUCCESSFUL" | "FAILED";
}

export function readEcsSignals(service: EcsServiceSnapshot): EcsSignals {
  const history = service.serviceDeployments?.[0];
  const classic = service.deployments.find((deployment) => deployment.taskDefinition === service.taskDefinitionArn) ?? service.deployments[0];
  const status = history?.status;
  let awsManaged: EcsSignals["awsManaged"];
  if (status && AWS_ROLLBACK_ACTIVE.has(status)) awsManaged = "IN_PROGRESS";
  else if (status === "ROLLBACK_SUCCESSFUL") awsManaged = "SUCCESSFUL";
  else if (status === "ROLLBACK_FAILED") awsManaged = "FAILED";
  return {
    ...(status ? { serviceDeploymentStatus: status } : {}),
    ...(classic?.rolloutState ? { rolloutState: classic.rolloutState } : {}),
    ...(classic?.rolloutStateReason ?? history?.statusReason
      ? { rolloutStateReason: classic?.rolloutStateReason ?? history?.statusReason }
      : {}),
    ...(awsManaged ? { awsManaged } : {}),
  };
}

export function decideHealth(input: {
  readonly service: EcsServiceSnapshot;
  readonly expectedTaskDefinitionArn: string;
  readonly expectedImageDigest: string;
  readonly liveImageDigest?: string;
  readonly previous: HealthStatus;
}): { health: HealthStatus; evidence: HealthEvidence; ecsDeploymentStatus?: string; ecsRolloutState?: string } {
  const signals = readEcsSignals(input.service);
  const taskDefinitionMatched = input.service.taskDefinitionArn === input.expectedTaskDefinitionArn;
  const imageDigestMatched = input.liveImageDigest !== undefined && input.liveImageDigest === input.expectedImageDigest;
  const failedDeployment = signals.rolloutState === "FAILED" || signals.awsManaged === "FAILED";
  const countsHealthy = healthy(input.service);
  const steadySuccess =
    taskDefinitionMatched &&
    imageDigestMatched &&
    countsHealthy &&
    !failedDeployment &&
    (signals.rolloutState === "COMPLETED" || signals.serviceDeploymentStatus === "SUCCESSFUL" || signals.awsManaged === "SUCCESSFUL");
  const inProgress =
    signals.rolloutState === "IN_PROGRESS" ||
    (signals.serviceDeploymentStatus !== undefined && IN_PROGRESS.has(signals.serviceDeploymentStatus));

  let proposed: HealthStatus = "UNKNOWN";
  if (signals.awsManaged === "IN_PROGRESS" || (inProgress && input.previous === "FAILED")) proposed = "RECOVERING";
  else if (failedDeployment || (signals.rolloutState === "FAILED")) proposed = "FAILED";
  else if (!taskDefinitionMatched && !inProgress && signals.rolloutState) proposed = "FAILED";
  else if (steadySuccess && (input.previous === "FAILED" || input.previous === "RECOVERING")) proposed = "RECOVERED";
  else if (steadySuccess) proposed = "HEALTHY";
  else if (taskDefinitionMatched && signals.rolloutState === "COMPLETED" && !countsHealthy) proposed = "DEGRADED";
  else if (inProgress) proposed = input.previous === "FAILED" || input.previous === "RECOVERING" ? "RECOVERING" : "UNKNOWN";

  const health = legalHealth(input.previous, proposed);
  const breaker = input.service.serviceDeployments?.[0]?.circuitBreaker;
  const evidence: HealthEvidence = {
    deploymentState: signals.serviceDeploymentStatus ?? signals.rolloutState ?? "UNKNOWN",
    ...(signals.rolloutState ? { rolloutState: signals.rolloutState } : {}),
    ...(signals.rolloutStateReason ? { rolloutStateReason: signals.rolloutStateReason } : {}),
    taskDefinitionMatched,
    imageDigestMatched,
    ...(input.service.runningCount !== undefined ? { runningCount: input.service.runningCount } : {}),
    ...(input.service.desiredCount !== undefined ? { desiredCount: input.service.desiredCount } : {}),
    ...(input.service.pendingCount !== undefined ? { pendingCount: input.service.pendingCount } : {}),
    failedDeployment,
    ...(input.service.circuitBreaker || breaker
      ? {
          circuitBreaker: {
            enabled: Boolean(input.service.circuitBreaker?.enable),
            rollbackEnabled: Boolean(input.service.circuitBreaker?.rollback),
            ...(breaker?.status ? { status: breaker.status } : {}),
            ...(breaker?.failureCount !== undefined ? { failureCount: breaker.failureCount } : {}),
            ...(breaker?.threshold !== undefined ? { threshold: breaker.threshold } : {}),
          },
        }
      : {}),
    ...(signals.awsManaged ? { awsManagedRollback: signals.awsManaged } : {}),
  };
  return {
    health,
    evidence,
    ...(signals.serviceDeploymentStatus ? { ecsDeploymentStatus: signals.serviceDeploymentStatus } : {}),
    ...(signals.rolloutState ? { ecsRolloutState: signals.rolloutState } : {}),
  };
}

const HEALTH_NEXT: Record<HealthStatus, readonly HealthStatus[]> = {
  UNKNOWN: ["UNKNOWN", "HEALTHY", "DEGRADED", "FAILED", "RECOVERING", "RECOVERED"],
  HEALTHY: ["HEALTHY", "DEGRADED", "FAILED", "RECOVERING", "UNKNOWN"],
  DEGRADED: ["DEGRADED", "HEALTHY", "FAILED", "RECOVERING", "UNKNOWN"],
  FAILED: ["FAILED", "RECOVERING", "RECOVERED"],
  RECOVERING: ["RECOVERING", "HEALTHY", "RECOVERED", "FAILED", "DEGRADED"],
  RECOVERED: ["RECOVERED", "HEALTHY", "DEGRADED", "FAILED", "RECOVERING"],
};

export function legalHealth(previous: HealthStatus, proposed: HealthStatus): HealthStatus {
  if ((HEALTH_NEXT[previous] ?? []).includes(proposed)) return proposed;
  if (previous === "FAILED" && proposed === "HEALTHY") return "RECOVERED";
  return previous;
}

export type RecoveryJudgment = "ROLLED_BACK" | "RECOVERY_FAILED" | "ROLLBACK_PENDING_VERIFICATION";

/**
 * Independent of the UpdateService response. A completed rollout whose running
 * count does not match is a failure, not a timeout.
 */
export function judgeRecovery(service: EcsServiceSnapshot, targetArn: string, digestMatched: boolean): RecoveryJudgment {
  const signals = readEcsSignals(service);
  if (signals.awsManaged === "FAILED" || signals.serviceDeploymentStatus === "ROLLBACK_FAILED") return "RECOVERY_FAILED";
  if (signals.rolloutState === "FAILED" && signals.awsManaged !== "SUCCESSFUL" && signals.awsManaged !== "IN_PROGRESS") {
    return "RECOVERY_FAILED";
  }
  const onTarget = service.taskDefinitionArn === targetArn;
  const inProgress =
    signals.awsManaged === "IN_PROGRESS" ||
    signals.rolloutState === "IN_PROGRESS" ||
    (signals.serviceDeploymentStatus !== undefined && IN_PROGRESS.has(signals.serviceDeploymentStatus));
  if (!onTarget) return inProgress ? "ROLLBACK_PENDING_VERIFICATION" : "RECOVERY_FAILED";
  const successful =
    signals.rolloutState === "COMPLETED" ||
    signals.serviceDeploymentStatus === "SUCCESSFUL" ||
    signals.awsManaged === "SUCCESSFUL";
  if (successful && digestMatched && healthy(service)) return "ROLLED_BACK";
  if (successful) return "RECOVERY_FAILED";
  return "ROLLBACK_PENDING_VERIFICATION";
}

export function awsManagedRollbackActive(service: EcsServiceSnapshot): boolean {
  return readEcsSignals(service).awsManaged === "IN_PROGRESS";
}

const VERIFIED_STATUSES = new Set(["DEPLOYED", "ROLLED_BACK", "AWS_MANAGED_ROLLED_BACK"]);

export function isVerifiedGood(row: DeploymentRecord): boolean {
  return Boolean(row.verifiedGoodAt) && !row.invalidatedAt && VERIFIED_STATUSES.has(row.status);
}

/** Most recent verified-good row for this binding and ECS service. Not the previous revision number. */
export function selectRollbackCandidate(
  rows: readonly DeploymentRecord[],
  binding: DeploymentBinding,
  excludeId: string,
): DeploymentRecord | undefined {
  return rows
    .filter(
      (row) =>
        row.id !== excludeId &&
        row.organizationId === binding.organizationId &&
        row.bindingId === binding.id &&
        row.ecsServiceArn === binding.ecsServiceArn &&
        row.awsAccountId === binding.awsAccountId &&
        row.awsRegion === binding.awsRegion &&
        isVerifiedGood(row),
    )
    .sort((left, right) => compareRecent(left, right))[0];
}

function compareRecent(left: DeploymentRecord, right: DeploymentRecord): number {
  const verified = (right.verifiedGoodAt ?? "").localeCompare(left.verifiedGoodAt ?? "");
  if (verified !== 0) return verified;
  const created = right.createdAt.localeCompare(left.createdAt);
  if (created !== 0) return created;
  return right.id.localeCompare(left.id);
}

function healthy(service: EcsServiceSnapshot): boolean {
  const desired = service.desiredCount ?? 0;
  const running = service.runningCount ?? 0;
  const pending = service.pendingCount ?? 0;
  return desired > 0 && running === desired && pending === 0;
}
