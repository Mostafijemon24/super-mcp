import type { EcsServiceSnapshot } from "./types.js";

export type RolloutJudgment = "DEPLOYED" | "VERIFICATION_FAILED" | "PENDING_VERIFICATION";

/**
 * Independent of the UpdateService response. COMPLETED with the wrong task
 * definition is a failure. IN_PROGRESS stays pending. An old revision that is
 * not moving is a failure, not a timeout.
 */
export function judgeRollout(service: EcsServiceSnapshot, targetArn: string): RolloutJudgment {
  const target = service.deployments.find((deployment) => deployment.taskDefinition === targetArn);
  if (target?.rolloutState === "FAILED") return "VERIFICATION_FAILED";
  const onTarget = service.taskDefinitionArn === targetArn;
  if (!onTarget) {
    if (target?.rolloutState === "IN_PROGRESS") return "PENDING_VERIFICATION";
    return "VERIFICATION_FAILED";
  }
  if (target?.rolloutState === "COMPLETED" && healthy(service)) return "DEPLOYED";
  if (target?.rolloutState === "IN_PROGRESS" || !target) return "PENDING_VERIFICATION";
  return "PENDING_VERIFICATION";
}

function healthy(service: EcsServiceSnapshot): boolean {
  const desired = service.desiredCount ?? 0;
  const running = service.runningCount ?? 0;
  const pending = service.pendingCount ?? 0;
  return desired > 0 && running === desired && pending === 0;
}

export function verificationOf(service: EcsServiceSnapshot, targetArn: string): {
  rollout: string;
  taskDefinitionVerified: boolean;
  runningTasksVerified: boolean;
} {
  const target = service.deployments.find((deployment) => deployment.taskDefinition === targetArn);
  return {
    rollout: target?.rolloutState ?? "UNKNOWN",
    taskDefinitionVerified: service.taskDefinitionArn === targetArn,
    runningTasksVerified: healthy(service) && service.taskDefinitionArn === targetArn,
  };
}
