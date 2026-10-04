import { Errors } from "@super-mcp/core";
import { DeploymentStatus, type DeploymentStatus as Status } from "./types.js";

const NEXT: Record<string, readonly Status[]> = {
  [DeploymentStatus.APPROVED]: [
    DeploymentStatus.EXECUTING,
    DeploymentStatus.ROLLING_BACK,
    DeploymentStatus.AWS_MANAGED_RECOVERY,
    DeploymentStatus.AWS_MANAGED_ROLLED_BACK,
    DeploymentStatus.RECOVERY_FAILED,
    DeploymentStatus.CONFLICT,
    DeploymentStatus.FAILED,
  ],
  [DeploymentStatus.EXECUTING]: [
    DeploymentStatus.PENDING_VERIFICATION,
    DeploymentStatus.VERIFICATION_FAILED,
    DeploymentStatus.DEPLOYED,
    DeploymentStatus.FAILED,
  ],
  [DeploymentStatus.PENDING_VERIFICATION]: [DeploymentStatus.DEPLOYED, DeploymentStatus.VERIFICATION_FAILED],
  [DeploymentStatus.DEPLOYED]: [DeploymentStatus.VERIFICATION_FAILED],
  [DeploymentStatus.ROLLING_BACK]: [
    DeploymentStatus.ROLLBACK_PENDING_VERIFICATION,
    DeploymentStatus.ROLLED_BACK,
    DeploymentStatus.ROLLBACK_FAILED,
    DeploymentStatus.RECOVERY_FAILED,
    DeploymentStatus.FAILED,
  ],
  [DeploymentStatus.ROLLBACK_PENDING_VERIFICATION]: [
    DeploymentStatus.ROLLED_BACK,
    DeploymentStatus.ROLLBACK_FAILED,
    DeploymentStatus.RECOVERY_FAILED,
  ],
  [DeploymentStatus.AWS_MANAGED_RECOVERY]: [DeploymentStatus.AWS_MANAGED_ROLLED_BACK, DeploymentStatus.RECOVERY_FAILED],
  [DeploymentStatus.ROLLED_BACK]: [DeploymentStatus.VERIFICATION_FAILED],
  [DeploymentStatus.AWS_MANAGED_ROLLED_BACK]: [DeploymentStatus.VERIFICATION_FAILED],
  [DeploymentStatus.VERIFICATION_FAILED]: [],
  [DeploymentStatus.FAILED]: [],
  [DeploymentStatus.CONFLICT]: [],
  [DeploymentStatus.BLOCKED]: [],
  [DeploymentStatus.ROLLBACK_FAILED]: [],
  [DeploymentStatus.RECOVERY_FAILED]: [],
};

export function assertTransition(from: Status, to: Status): void {
  if (!(NEXT[from] ?? []).includes(to)) {
    throw Errors.conflict(`Deployment cannot move from ${from} to ${to}`);
  }
}
