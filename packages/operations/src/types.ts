export const EXECUTION_STATES = [
  "QUEUED",
  "CLAIMED",
  "RUNNING",
  "WAITING",
  "VERIFYING",
  "COMPLETED",
  "FAILED",
  "RETRY_WAIT",
  "UNKNOWN",
  "CANCELED",
  "EXPIRED",
  "RECOVERY_REQUIRED",
  "DEAD_LETTER",
] as const;

export type ExecutionState = (typeof EXECUTION_STATES)[number];

export type EnvironmentName = "development" | "test" | "staging" | "production";

export type LockMode = "WAIT" | "CONFLICT" | "QUEUE";

export type ExecutionKind = "general" | "planner" | "mcp" | "media" | "deployment";

export type CrashPoint = "before_send" | "after_send" | "during_verify";

export interface ResourceRef {
  readonly type: string;
  readonly id: string;
}

export interface HeldLock {
  readonly type: string;
  readonly id: string;
  readonly fencingToken: number;
}

export interface ExecutionRecord {
  id: string;
  organizationId: string;
  planId: string | null;
  stepId: string | null;
  requestId: string;
  actorId: string;
  capabilityId: string;
  provider: string;
  connectionId: string | null;
  operation: string;
  targetKey: string;
  targetBinding: string;
  idempotencyKey: string;
  idempotencyExpiresAt: string;
  state: ExecutionState;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  fencingToken: number;
  attempt: number;
  maxAttempts: number;
  queuedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  heartbeatAt: string | null;
  notBefore: string | null;
  lastErrorCode: string | null;
  resultHash: string | null;
  approvalId: string | null;
  approvalHash: string | null;
  approvalExpiresAt: string | null;
  planHash: string | null;
  capabilityHash: string;
  policyVersion: string;
  mutation: boolean;
  idempotent: boolean;
  highRisk: boolean;
  providerSent: boolean;
  verificationState: "PENDING" | "PASSED" | "FAILED" | "UNKNOWN";
  pendingVerified: boolean | null;
  estimatedCostMinor: number | null;
  actualCostMinor: number | null;
  environment: EnvironmentName;
  resourceEnvironment: EnvironmentName;
  parentExecutionId: string | null;
  crashPoint: CrashPoint | null;
  kind: ExecutionKind;
  lockMode: LockMode;
  heldLocks: HeldLock[];
  resources: ResourceRef[];
}

export interface AuditRecord {
  id: string;
  organizationId: string;
  executionId: string | null;
  planId: string | null;
  actorId: string;
  provider: string | null;
  capabilityId: string | null;
  action: string;
  outcome: string;
  prevHash: string;
  rowHash: string;
  createdAt: string;
}

export interface UsageRecord {
  id: string;
  organizationId: string;
  executionId: string;
  capabilityId: string;
  provider: string;
  units: number;
  estimatedCost: number | null;
  actualCost: number | null;
  createdAt: string;
}

export interface AlertRecord {
  id: string;
  organizationId: string;
  kind: string;
  code: string;
  createdAt: string;
}

export interface LockRecord {
  organizationId: string;
  resourceType: string;
  resourceId: string;
  lockOwner: string;
  fencingToken: number;
  expiresAt: string;
  executionId: string;
}

export interface Actor {
  readonly actorId: string;
  readonly organizationId: string;
}

export interface WorkerIdentity {
  readonly workerId: string;
  readonly organizationId: string;
  readonly system: boolean;
}

export interface SubmitInput {
  readonly capabilityId: string;
  readonly provider: string;
  readonly operation: string;
  readonly targetKey: string;
  readonly targetBinding: string;
  readonly resourceEnvironment: EnvironmentName;
  readonly mutation: boolean;
  readonly idempotent: boolean;
  readonly highRisk: boolean;
  readonly resources: readonly ResourceRef[];
  readonly clientKey: string;
  readonly planId?: string;
  readonly stepId?: string;
  readonly requestId: string;
  readonly capabilityHash: string;
  readonly planHash?: string;
  readonly connectionId?: string;
  readonly approvalId?: string;
  readonly approvalHash?: string;
  readonly estimatedCostMinor?: number | null;
  readonly lockMode?: LockMode;
  readonly crashPoint?: CrashPoint;
  readonly parentExecutionId?: string;
  readonly productionResource?: boolean;
}

export interface EffectResult {
  readonly sent: boolean;
  readonly verified: boolean;
  readonly unknown: boolean;
  readonly outputHash?: string;
  readonly actualCostMinor?: number | null;
  readonly sessionLost?: boolean;
}

export interface ExecutionEffect {
  perform(record: ExecutionRecord): Promise<EffectResult>;
}

export interface OperationsMetrics {
  execution_started_total: number;
  execution_completed_total: number;
  execution_failed_total: number;
  execution_unknown_total: number;
  execution_recovery_total: number;
  execution_duration_ms: number[];
  queue_depth: number;
  queue_wait_duration_ms: number[];
  worker_lease_expired: number;
  lock_conflict: number;
  lock_wait: number;
  quota_block: number;
  rate_limit: number;
  verification_failure: number;
  approval_expired: number;
}

export interface WorkerHealth {
  workerId: string;
  organizationId: string;
  heartbeatAt: string | null;
  active: number;
  failed: number;
  leaseExpired: number;
}
