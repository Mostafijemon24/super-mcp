export const PLAN_STATES = [
  "DRAFT",
  "VALIDATING",
  "READY",
  "APPROVAL_REQUIRED",
  "EXECUTING",
  "PAUSED",
  "REPLANNING",
  "COMPLETED",
  "PARTIALLY_COMPLETED",
  "FAILED",
  "CANCELED",
  "BLOCKED",
] as const;
export type PlanState = (typeof PLAN_STATES)[number];

export const STEP_STATES = [
  "PENDING",
  "READY",
  "APPROVAL_REQUIRED",
  "EXECUTING",
  "VERIFYING",
  "COMPLETED",
  "FAILED",
  "BLOCKED",
  "SKIPPED",
  "CANCELED",
] as const;
export type StepState = (typeof STEP_STATES)[number];

export const CAPABILITY_SOURCES = ["NATIVE", "EXTERNAL_MCP", "BROWSER", "MEDIA", "DEPLOYMENT", "OTHER"] as const;
export type CapabilitySource = (typeof CAPABILITY_SOURCES)[number];

export interface CapabilityAnnotation {
  readonly purpose?: string;
  readonly source?: CapabilitySource;
  readonly trust?: string;
  readonly schemaHash?: string;
  readonly federationServerId?: string;
  readonly protocolEra?: "MODERN" | "LEGACY";
  readonly costMinor?: number | "UNKNOWN";
  readonly blocked?: boolean;
  readonly stale?: boolean;
  readonly resourceKey?: string;
  readonly untrustedDescription?: string;
}

export interface CapabilityNode {
  readonly capabilityId: string;
  readonly version: string;
  readonly source: CapabilitySource;
  readonly provider?: string;
  readonly category: string;
  readonly permissions: readonly string[];
  readonly risk: string;
  readonly approvalRequired: boolean;
  readonly verification: string;
  readonly idempotent: boolean;
  readonly tenantScoped: true;
  readonly costMinor: number | null;
  readonly availability: "AVAILABLE" | "UNAUTHORIZED" | "DISABLED" | "STALE" | "BLOCKED" | "UNAVAILABLE";
  readonly purpose: string;
  readonly schemaHash: string;
  readonly federationServerId?: string;
  readonly protocolEra?: "MODERN" | "LEGACY";
  readonly trust?: string;
  readonly resourceKey?: string;
  readonly mutation: boolean;
  readonly selectable: boolean;
  readonly untrustedDescription?: string;
}

export interface PlanStep {
  id: string;
  capabilityId: string;
  capabilityVersion: string;
  source: CapabilitySource;
  purpose: string;
  input: Record<string, unknown>;
  dependencies: string[];
  expectedOutput: string;
  risk: string;
  verification: string;
  schemaHash: string;
  providerId?: string;
  resourceKey?: string;
  state: StepState;
  verificationState: "NOT_REQUIRED" | "VERIFIED" | "UNVERIFIED" | "FAILED" | "UNAVAILABLE" | "UNKNOWN";
  attempt: number;
  mutation: boolean;
  idempotent: boolean;
  costMinor: number | null;
  executionId?: string;
  resultHash?: string;
  result?: Record<string, unknown>;
}

export interface StoredPlan {
  id: string;
  organizationId: string;
  actorId: string;
  parentPlanId?: string;
  planVersion: number;
  intentHash: string;
  intentSummary: string;
  planHash: string;
  state: PlanState;
  risk: string;
  estimatedCostMinor: number | null;
  actualCostMinor: number | null;
  policyVersion: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  explanation: string;
  steps: PlanStep[];
  lineageHashes: string[];
  replanCount: number;
  toolCalls: number;
  objectiveKind: string;
  constraints: Record<string, unknown>;
}

export interface ExecutionRow {
  readonly id: string;
  readonly organizationId: string;
  readonly planId: string;
  readonly stepId: string;
  readonly attempt: number;
  readonly state: string;
  readonly executionId?: string;
  readonly resultHash?: string;
  readonly verificationState: string;
  readonly startedAt: string;
  readonly completedAt?: string;
}

export interface PlannerLimits {
  readonly maxPlanSteps: number;
  readonly maxDependencies: number;
  readonly maxToolCalls: number;
  readonly maxReplans: number;
  readonly maxExecutionMs: number;
  readonly maxEstimatedCostMinor?: number;
  readonly planTtlMs: number;
  readonly maxConcurrentPlans: number;
  readonly maxPlansPerMinute: number;
  readonly maxModelCalls: number;
}

export const DEFAULT_LIMITS: PlannerLimits = {
  maxPlanSteps: 8,
  maxDependencies: 8,
  maxToolCalls: 8,
  maxReplans: 2,
  maxExecutionMs: 30_000,
  planTtlMs: 15 * 60_000,
  maxConcurrentPlans: 4,
  maxPlansPerMinute: 30,
  maxModelCalls: 2,
};

export interface PlannerPolicy {
  readonly allowBrowserFallback: boolean;
  readonly allowEquivalentFallback: boolean;
  readonly requireKnownCost: boolean;
  readonly allowParallelReads: boolean;
  readonly allowUnverifiedMutations: boolean;
  readonly policyVersion: string;
}

export const DEFAULT_POLICY: PlannerPolicy = {
  allowBrowserFallback: false,
  allowEquivalentFallback: false,
  requireKnownCost: false,
  allowParallelReads: true,
  allowUnverifiedMutations: false,
  policyVersion: "planner-policy-1",
};

export interface PlanApproval {
  readonly approved?: boolean;
  readonly approvalId?: string;
  readonly organizationId?: string;
  readonly actorId?: string;
  readonly planId?: string;
  readonly planHash?: string;
  readonly stepIds?: readonly string[];
  readonly capabilityIds?: readonly string[];
  readonly targets?: readonly string[];
  readonly risk?: string;
  readonly estimatedCost?: string;
  readonly policyVersion?: string;
}

export interface PlanProposal {
  readonly steps: readonly {
    readonly id: string;
    readonly capabilityId: string;
    readonly input?: Record<string, unknown>;
    readonly dependencies?: readonly string[];
  }[];
}
