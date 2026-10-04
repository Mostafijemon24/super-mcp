import { Errors } from "@super-mcp/core";
import { DeploymentStatus, type DeploymentStatus as Status } from "./types.js";

const NEXT: Record<string, readonly Status[]> = {
  [DeploymentStatus.APPROVED]: [DeploymentStatus.EXECUTING, DeploymentStatus.CONFLICT, DeploymentStatus.FAILED],
  [DeploymentStatus.EXECUTING]: [
    DeploymentStatus.PENDING_VERIFICATION,
    DeploymentStatus.VERIFICATION_FAILED,
    DeploymentStatus.DEPLOYED,
    DeploymentStatus.FAILED,
  ],
  [DeploymentStatus.PENDING_VERIFICATION]: [DeploymentStatus.DEPLOYED, DeploymentStatus.VERIFICATION_FAILED],
  [DeploymentStatus.DEPLOYED]: [DeploymentStatus.VERIFICATION_FAILED],
  [DeploymentStatus.VERIFICATION_FAILED]: [],
  [DeploymentStatus.FAILED]: [],
  [DeploymentStatus.CONFLICT]: [],
  [DeploymentStatus.BLOCKED]: [],
};

export function assertTransition(from: Status, to: Status): void {
  if (!(NEXT[from] ?? []).includes(to)) {
    throw Errors.conflict(`Deployment cannot move from ${from} to ${to}`);
  }
}
