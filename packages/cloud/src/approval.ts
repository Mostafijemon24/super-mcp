import { Errors } from "@super-mcp/core";

/**
 * Identity an approval must bind before any future cloud mutation runs.
 * Phase 13 does not perform those mutations; it fixes the binding shape so a
 * later approval for resource A cannot be replayed against resource B.
 */
export interface CloudApprovalTarget {
  readonly provider: string;
  readonly connectionId: string;
  readonly accountId: string;
  readonly region?: string;
  readonly service: string;
  readonly resourceId: string;
  readonly resourceArn?: string;
  readonly operation: string;
  readonly requestedState?: string;
  readonly risk: string;
}

const REQUIRED = ["provider", "connectionId", "accountId", "service", "resourceId", "operation", "risk"] as const;

export function buildCloudApprovalTarget(input: CloudApprovalTarget): CloudApprovalTarget {
  for (const key of REQUIRED) {
    const value = input[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw Errors.validation(`Cloud approval target missing ${key}`);
    }
  }
  return {
    provider: input.provider,
    connectionId: input.connectionId,
    accountId: input.accountId,
    service: input.service,
    resourceId: input.resourceId,
    operation: input.operation,
    risk: input.risk,
    ...(input.region ? { region: input.region } : {}),
    ...(input.resourceArn ? { resourceArn: input.resourceArn } : {}),
    ...(input.requestedState ? { requestedState: input.requestedState } : {}),
  };
}

/** True only when every bound field matches. A different ARN is a different approval. */
export function approvalTargetsMatch(a: CloudApprovalTarget, b: CloudApprovalTarget): boolean {
  return (
    a.provider === b.provider &&
    a.connectionId === b.connectionId &&
    a.accountId === b.accountId &&
    (a.region ?? "") === (b.region ?? "") &&
    a.service === b.service &&
    a.resourceId === b.resourceId &&
    (a.resourceArn ?? "") === (b.resourceArn ?? "") &&
    a.operation === b.operation &&
    (a.requestedState ?? "") === (b.requestedState ?? "") &&
    a.risk === b.risk
  );
}
