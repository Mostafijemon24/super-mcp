import { Errors } from "@super-mcp/core";
import type { EnvironmentName } from "./types.js";

export interface OperationsConfig {
  readonly environment: EnvironmentName;
  readonly leaseMs: number;
  readonly heartbeatMs: number;
  readonly maxAttempts: number;
  readonly maxRetryDurationMs: number;
  readonly maxConcurrent: number;
  readonly maxQueued: number;
  readonly maxPlanner: number;
  readonly maxMcp: number;
  readonly maxMedia: number;
  readonly maxDeployment: number;
  readonly maxStorage: number;
  readonly maxEstimatedCostMinor: number;
  readonly rateLimit: number;
  readonly burst: number;
  readonly rateWindowMs: number;
  readonly idempotencyRetentionMs: number;
  readonly auditRetentionMs: number;
  readonly executionRetentionMs: number;
  readonly deadLetterRetentionMs: number;
  readonly pollIntervalMs: number;
  readonly workerConcurrency: number;
  readonly lockMs: number;
  readonly queueBacklogAlert: number;
  readonly circuitFailures: number;
  readonly circuitOpenMs: number;
  readonly flags?: Readonly<Record<string, boolean>>;
}

export const DEFAULT_OPERATIONS_CONFIG: OperationsConfig = {
  environment: "development",
  leaseMs: 30_000,
  heartbeatMs: 10_000,
  maxAttempts: 3,
  maxRetryDurationMs: 300_000,
  maxConcurrent: 2,
  maxQueued: 8,
  maxPlanner: 4,
  maxMcp: 8,
  maxMedia: 2,
  maxDeployment: 1,
  maxStorage: 10,
  maxEstimatedCostMinor: 100_000,
  rateLimit: 20,
  burst: 5,
  rateWindowMs: 60_000,
  idempotencyRetentionMs: 86_400_000,
  auditRetentionMs: 90 * 86_400_000,
  executionRetentionMs: 30 * 86_400_000,
  deadLetterRetentionMs: 90 * 86_400_000,
  pollIntervalMs: 1_000,
  workerConcurrency: 2,
  lockMs: 30_000,
  queueBacklogAlert: 100,
  circuitFailures: 3,
  circuitOpenMs: 30_000,
};

const BLOCKED_FLAGS = [
  "disableRls",
  "disableAuthorization",
  "disablePolicy",
  "disableApproval",
  "disableVerification",
] as const;

export function assertSecurityFlags(flags: Readonly<Record<string, unknown>>): void {
  for (const key of BLOCKED_FLAGS) {
    if (flags[key] === true) {
      throw Errors.forbidden(`Feature flag cannot disable ${key}`);
    }
  }
}

const RUNTIME_ENVIRONMENTS = ["development", "test", "staging", "production"] as const;

/**
 * The only environment input. `NODE_ENV` and the request hostname are not read.
 * An unset value stays `development`, which cannot pass a deployed-environment check.
 */
export function resolveRuntimeEnvironment(source: {
  readonly SUPER_MCP_ENVIRONMENT?: string;
}): EnvironmentName {
  const raw = source.SUPER_MCP_ENVIRONMENT;
  if (raw === undefined || raw === "") return "development";
  if ((RUNTIME_ENVIRONMENTS as readonly string[]).includes(raw)) return raw as EnvironmentName;
  throw Errors.validation("SUPER_MCP_ENVIRONMENT must be development, test, staging, or production");
}

/** Staging and production processes must name the environment. Hostname cannot satisfy this. */
export function assertDeployedEnvironment(source: {
  readonly SUPER_MCP_ENVIRONMENT?: string;
}): "staging" | "production" {
  const environment = resolveRuntimeEnvironment(source);
  if (environment !== "staging" && environment !== "production") {
    throw Errors.validation("A deployed process must set SUPER_MCP_ENVIRONMENT to staging or production");
  }
  return environment;
}

export function validateOperationsConfig(config: OperationsConfig): OperationsConfig {
  assertSecurityFlags(config.flags ?? {});
  if (config.heartbeatMs >= config.leaseMs) {
    throw Errors.validation("Heartbeat interval must be shorter than the lease");
  }
  if (config.burst > config.rateLimit || config.burst < 1) {
    throw Errors.validation("Burst must be bounded by the rate limit");
  }
  const positive = [
    config.leaseMs,
    config.maxAttempts,
    config.maxRetryDurationMs,
    config.maxConcurrent,
    config.maxQueued,
    config.maxPlanner,
    config.maxMcp,
    config.maxMedia,
    config.maxDeployment,
    config.maxStorage,
    config.maxEstimatedCostMinor,
    config.workerConcurrency,
    config.lockMs,
    config.circuitFailures,
  ];
  if (positive.some((value) => value < 1)) {
    throw Errors.validation("Safety limits must stay restrictive and positive");
  }
  if (!["development", "test", "staging", "production"].includes(config.environment)) {
    throw Errors.validation("Environment must be explicit");
  }
  return config;
}
