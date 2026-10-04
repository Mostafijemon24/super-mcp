import { Errors } from "@super-mcp/core";
import { DEFAULT_OPERATIONS_CONFIG, resolveRuntimeEnvironment, validateOperationsConfig, type OperationsConfig } from "./config.js";

export function loadWorkerConfig(source: {
  readonly SUPER_MCP_ENVIRONMENT?: string;
  readonly SUPER_MCP_WORKER_CONCURRENCY?: string;
}): OperationsConfig {
  const environment = resolveRuntimeEnvironment(source);
  if (environment !== "staging" && environment !== "production") {
    throw Errors.validation("A worker process must set SUPER_MCP_ENVIRONMENT to staging or production");
  }
  const rawConcurrency = source.SUPER_MCP_WORKER_CONCURRENCY;
  const workerConcurrency = rawConcurrency === undefined || rawConcurrency === ""
    ? DEFAULT_OPERATIONS_CONFIG.workerConcurrency
    : Number(rawConcurrency);
  if (!Number.isInteger(workerConcurrency)) {
    throw Errors.validation("SUPER_MCP_WORKER_CONCURRENCY must be a positive integer");
  }
  return validateOperationsConfig({
    ...DEFAULT_OPERATIONS_CONFIG,
    environment,
    workerConcurrency,
  });
}
