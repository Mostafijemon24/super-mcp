/**
 * Structured error hierarchy for Super MCP.
 *
 * Every error carries a stable machine-readable `code` and an HTTP-ish
 * `status`, so transport layers (MCP Gateway, REST API) can translate a
 * domain error into the correct protocol response without leaking internals.
 */
export type ErrorCode =
  | "UNAUTHENTICATED"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "REAUTH_REQUIRED"
  | "SCOPE_REQUIRED"
  | "CONNECTION_REQUIRED"
  | "CONNECTION_REVOKED"
  | "APPROVAL_REQUIRED"
  | "REQUIRES_INPUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "BLOCKED"
  | "VALIDATION"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "PROVIDER_UNAVAILABLE"
  | "REMOTE_ERROR"
  | "PARTIAL_FAILURE"
  | "CAPABILITY_NOT_SUPPORTED"
  | "CONNECTOR_UPGRADE_REQUIRED"
  | "PROTOCOL_VERSION_UNSUPPORTED"
  | "EXTERNAL_CREDENTIAL_REQUIRED"
  | "STRICT_MODE_STOP"
  | "VERIFICATION_FAILED"
  | "ROLLBACK_NOT_AVAILABLE"
  | "RECOVERY_IN_PROGRESS"
  | "RECOVERY_FAILED"
  | "BROWSER_SESSION_REQUIRED"
  | "BROWSER_SESSION_EXPIRED"
  | "BROWSER_SESSION_CLOSED"
  | "BROWSER_SESSION_LOST"
  | "BROWSER_POLICY_BLOCKED"
  | "BROWSER_ORIGIN_BLOCKED"
  | "BROWSER_NAVIGATION_BLOCKED"
  | "BROWSER_SSRF_BLOCKED"
  | "BROWSER_PERMISSION_BLOCKED"
  | "BROWSER_ACTION_BLOCKED"
  | "BROWSER_DOWNLOAD_BLOCKED"
  | "BROWSER_UPLOAD_BLOCKED"
  | "BROWSER_RESOURCE_LIMIT"
  | "BROWSER_ACTION_TIMEOUT"
  | "BROWSER_HUMAN_ACTION_REQUIRED"
  | "BROWSER_VERIFICATION_FAILED"
  | "BROWSER_UNAVAILABLE"
  | "MEDIA_PROVIDER_UNAVAILABLE"
  | "MEDIA_PROVIDER_AUTH_REQUIRED"
  | "MEDIA_QUOTA_EXCEEDED"
  | "MEDIA_COST_LIMIT_EXCEEDED"
  | "MEDIA_JOB_TIMEOUT"
  | "MEDIA_ARTIFACT_INVALID"
  | "MEDIA_STORAGE_FAILED"
  | "MEDIA_PROVIDER_REJECTED"
  | "MEDIA_PROVIDER_RATE_LIMITED"
  | "MEDIA_TRANSFORM_LIMIT_EXCEEDED"
  | "MEDIA_SSRF_BLOCKED"
  | "MEDIA_RECONCILIATION_REQUIRED"
  | "PLAN_INVALID"
  | "PLAN_CYCLE_DETECTED"
  | "PLAN_STALE"
  | "PLAN_EXPIRED"
  | "CAPABILITY_UNAVAILABLE"
  | "CAPABILITY_STALE"
  | "TARGET_AMBIGUOUS"
  | "REPLAN_REQUIRED"
  | "POLICY_BLOCKED"
  | "PLAN_EXECUTION_FAILED"
  | "PLAN_TOO_COMPLEX"
  | "PLANNER_LOOP_DETECTED"
  | "PLANNER_UNAVAILABLE"
  | "MCP_PROTOCOL_ERROR"
  | "MCP_CONNECTION_ERROR"
  | "MCP_AUTH_ERROR"
  | "MCP_TIMEOUT"
  | "MCP_SCHEMA_ERROR"
  | "MCP_OUTPUT_INVALID"
  | "MCP_SERVER_ERROR"
  | "MCP_UNSUPPORTED"
  | "QUOTA_EXCEEDED"
  | "LEASE_FENCED"
  | "RECOVERY_REQUIRED"
  | "INTERNAL";

export interface AppErrorOptions {
  readonly status?: number;
  readonly details?: Record<string, unknown>;
  readonly cause?: unknown;
  /** Required OAuth scopes, surfaced for SCOPE_REQUIRED challenges. */
  readonly requiredScopes?: readonly string[];
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  readonly requiredScopes?: readonly string[];

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.status = options.status ?? defaultStatusForCode(code);
    this.details = options.details;
    this.requiredScopes = options.requiredScopes;
  }

  toJSON(): Record<string, unknown> {
    return {
      error: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
      ...(this.requiredScopes ? { requiredScopes: this.requiredScopes } : {}),
    };
  }
}

function defaultStatusForCode(code: ErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
    case "REAUTH_REQUIRED":
      return 401;
    case "UNAUTHORIZED":
    case "FORBIDDEN":
    case "SCOPE_REQUIRED":
    case "CONNECTION_REVOKED":
      return 403;
    case "CONNECTION_REQUIRED":
    case "APPROVAL_REQUIRED":
      return 428;
    case "REQUIRES_INPUT":
      return 422;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
    case "BLOCKED":
    case "ROLLBACK_NOT_AVAILABLE":
    case "RECOVERY_IN_PROGRESS":
      return 409;
    case "VALIDATION":
      return 422;
    case "RATE_LIMITED":
      return 429;
    case "TIMEOUT":
      return 504;
    case "PROVIDER_UNAVAILABLE":
    case "REMOTE_ERROR":
      return 502;
    case "PARTIAL_FAILURE":
      return 207;
    case "CONNECTOR_UPGRADE_REQUIRED":
      return 426;
    case "PROTOCOL_VERSION_UNSUPPORTED":
      return 505;
    case "CAPABILITY_NOT_SUPPORTED":
    case "EXTERNAL_CREDENTIAL_REQUIRED":
    case "STRICT_MODE_STOP":
      return 400;
    case "VERIFICATION_FAILED":
    case "RECOVERY_FAILED":
    case "BROWSER_VERIFICATION_FAILED":
    case "INTERNAL":
      return 500;
    case "BROWSER_SESSION_REQUIRED":
    case "BROWSER_SESSION_EXPIRED":
    case "BROWSER_SESSION_CLOSED":
    case "BROWSER_SESSION_LOST":
      return 409;
    case "BROWSER_POLICY_BLOCKED":
    case "BROWSER_ORIGIN_BLOCKED":
    case "BROWSER_NAVIGATION_BLOCKED":
    case "BROWSER_SSRF_BLOCKED":
    case "BROWSER_PERMISSION_BLOCKED":
    case "BROWSER_ACTION_BLOCKED":
    case "BROWSER_DOWNLOAD_BLOCKED":
    case "BROWSER_UPLOAD_BLOCKED":
      return 403;
    case "BROWSER_RESOURCE_LIMIT":
      return 429;
    case "BROWSER_ACTION_TIMEOUT":
      return 504;
    case "BROWSER_HUMAN_ACTION_REQUIRED":
      return 428;
    case "BROWSER_UNAVAILABLE":
    case "MEDIA_PROVIDER_UNAVAILABLE":
      return 503;
    case "MEDIA_PROVIDER_AUTH_REQUIRED":
      return 401;
    case "MEDIA_QUOTA_EXCEEDED":
    case "MEDIA_PROVIDER_RATE_LIMITED":
    case "MEDIA_TRANSFORM_LIMIT_EXCEEDED":
      return 429;
    case "MEDIA_COST_LIMIT_EXCEEDED":
    case "MEDIA_SSRF_BLOCKED":
      return 403;
    case "MEDIA_JOB_TIMEOUT":
      return 504;
    case "MEDIA_ARTIFACT_INVALID":
    case "MEDIA_PROVIDER_REJECTED":
      return 422;
    case "MEDIA_STORAGE_FAILED":
      return 500;
    case "MEDIA_RECONCILIATION_REQUIRED":
      return 409;
    case "PLAN_INVALID":
    case "PLAN_CYCLE_DETECTED":
    case "PLAN_TOO_COMPLEX":
    case "TARGET_AMBIGUOUS":
      return 422;
    case "PLAN_STALE":
    case "PLAN_EXPIRED":
    case "CAPABILITY_STALE":
    case "REPLAN_REQUIRED":
    case "PLANNER_LOOP_DETECTED":
      return 409;
    case "CAPABILITY_UNAVAILABLE":
    case "PLANNER_UNAVAILABLE":
      return 503;
    case "POLICY_BLOCKED":
      return 403;
    case "PLAN_EXECUTION_FAILED":
      return 500;
    case "MCP_AUTH_ERROR":
      return 401;
    case "MCP_SCHEMA_ERROR":
    case "MCP_OUTPUT_INVALID":
      return 422;
    case "MCP_TIMEOUT":
      return 504;
    case "MCP_PROTOCOL_ERROR":
    case "MCP_CONNECTION_ERROR":
    case "MCP_SERVER_ERROR":
      return 502;
    case "MCP_UNSUPPORTED":
      return 505;
    case "QUOTA_EXCEEDED":
      return 429;
    case "LEASE_FENCED":
    case "RECOVERY_REQUIRED":
      return 409;
  }
}

export const Errors = {
  unauthenticated: (message = "Authentication required", options?: AppErrorOptions) =>
    new AppError("UNAUTHENTICATED", message, options),
  reauthRequired: (message = "Re-authentication required", options?: AppErrorOptions) =>
    new AppError("REAUTH_REQUIRED", message, options),
  scopeRequired: (requiredScopes: readonly string[], message = "Additional permission required") =>
    new AppError("SCOPE_REQUIRED", message, { requiredScopes }),
  connectionRequired: (providerId: string, message?: string) =>
    new AppError("CONNECTION_REQUIRED", message ?? `Connection required: ${providerId}`, {
      details: { providerId, action: "connect" },
    }),
  connectionRevoked: (message = "Connection has been revoked", details?: Record<string, unknown>) =>
    new AppError("CONNECTION_REVOKED", message, { details }),
  approvalRequired: (message = "Approval required for this operation", details?: Record<string, unknown>) =>
    new AppError("APPROVAL_REQUIRED", message, { details }),
  requiresInput: (message: string, details?: Record<string, unknown>) =>
    new AppError("REQUIRES_INPUT", message, { details }),
  timeout: (message: string, details?: Record<string, unknown>) =>
    new AppError("TIMEOUT", message, { details }),
  remoteError: (message: string, details?: Record<string, unknown>) =>
    new AppError("REMOTE_ERROR", message, { details }),
  partialFailure: (message: string, details?: Record<string, unknown>) =>
    new AppError("PARTIAL_FAILURE", message, { details }),
  connectorUpgradeRequired: (message: string, details?: Record<string, unknown>) =>
    new AppError("CONNECTOR_UPGRADE_REQUIRED", message, { details }),
  protocolVersionUnsupported: (message: string, details?: Record<string, unknown>) =>
    new AppError("PROTOCOL_VERSION_UNSUPPORTED", message, { details }),
  unauthorized: (message = "Not authorized", options?: AppErrorOptions) =>
    new AppError("UNAUTHORIZED", message, options),
  forbidden: (message = "Forbidden", options?: AppErrorOptions) =>
    new AppError("FORBIDDEN", message, options),
  rateLimited: (message = "Rate limited", options?: AppErrorOptions) =>
    new AppError("RATE_LIMITED", message, options),
  notFound: (message = "Not found", options?: AppErrorOptions) =>
    new AppError("NOT_FOUND", message, options),
  conflict: (message: string, details?: Record<string, unknown>) =>
    new AppError("CONFLICT", message, { details }),
  blocked: (message: string, details?: Record<string, unknown>) =>
    new AppError("BLOCKED", message, { details }),
  validation: (message: string, details?: Record<string, unknown>) =>
    new AppError("VALIDATION", message, { details }),
  providerUnavailable: (message: string, options?: AppErrorOptions) =>
    new AppError("PROVIDER_UNAVAILABLE", message, options),
  capabilityNotSupported: (message: string, options?: AppErrorOptions) =>
    new AppError("CAPABILITY_NOT_SUPPORTED", message, options),
  externalCredentialRequired: (message: string, details?: Record<string, unknown>) =>
    new AppError("EXTERNAL_CREDENTIAL_REQUIRED", message, { details }),
  strictModeStop: (message: string, details?: Record<string, unknown>) =>
    new AppError("STRICT_MODE_STOP", message, { details }),
  verificationFailed: (message: string, details?: Record<string, unknown>) =>
    new AppError("VERIFICATION_FAILED", message, { details }),
  rollbackNotAvailable: (message: string, details?: Record<string, unknown>) =>
    new AppError("ROLLBACK_NOT_AVAILABLE", message, { details }),
  recoveryInProgress: (message: string, details?: Record<string, unknown>) =>
    new AppError("RECOVERY_IN_PROGRESS", message, { details }),
  recoveryFailed: (message: string, details?: Record<string, unknown>) =>
    new AppError("RECOVERY_FAILED", message, { details }),
  browserSessionRequired: (message = "Browser session required", details?: Record<string, unknown>) =>
    new AppError("BROWSER_SESSION_REQUIRED", message, { details }),
  browserSessionExpired: (message = "Browser session expired", details?: Record<string, unknown>) =>
    new AppError("BROWSER_SESSION_EXPIRED", message, { details }),
  browserSessionClosed: (message = "Browser session closed", details?: Record<string, unknown>) =>
    new AppError("BROWSER_SESSION_CLOSED", message, { details }),
  browserSessionLost: (message = "Browser session was lost", details?: Record<string, unknown>) =>
    new AppError("BROWSER_SESSION_LOST", message, { details }),
  browserPolicyBlocked: (message: string, details?: Record<string, unknown>) =>
    new AppError("BROWSER_POLICY_BLOCKED", message, { details }),
  browserOriginBlocked: (message = "Origin is not allowed", details?: Record<string, unknown>) =>
    new AppError("BROWSER_ORIGIN_BLOCKED", message, { details }),
  browserNavigationBlocked: (message = "Navigation blocked", details?: Record<string, unknown>) =>
    new AppError("BROWSER_NAVIGATION_BLOCKED", message, { details }),
  browserSsrfBlocked: (message = "Navigation target is not a public address", details?: Record<string, unknown>) =>
    new AppError("BROWSER_SSRF_BLOCKED", message, { details }),
  browserPermissionBlocked: (message = "Browser permission denied", details?: Record<string, unknown>) =>
    new AppError("BROWSER_PERMISSION_BLOCKED", message, { details }),
  browserActionBlocked: (message: string, details?: Record<string, unknown>) =>
    new AppError("BROWSER_ACTION_BLOCKED", message, { details }),
  browserDownloadBlocked: (message = "Download blocked", details?: Record<string, unknown>) =>
    new AppError("BROWSER_DOWNLOAD_BLOCKED", message, { details }),
  browserUploadBlocked: (message = "Upload blocked", details?: Record<string, unknown>) =>
    new AppError("BROWSER_UPLOAD_BLOCKED", message, { details }),
  browserResourceLimit: (message: string, details?: Record<string, unknown>) =>
    new AppError("BROWSER_RESOURCE_LIMIT", message, { details }),
  browserActionTimeout: (message = "Browser action timed out", details?: Record<string, unknown>) =>
    new AppError("BROWSER_ACTION_TIMEOUT", message, { details }),
  browserHumanActionRequired: (message = "Human action required", details?: Record<string, unknown>) =>
    new AppError("BROWSER_HUMAN_ACTION_REQUIRED", message, { details }),
  browserVerificationFailed: (message: string, details?: Record<string, unknown>) =>
    new AppError("BROWSER_VERIFICATION_FAILED", message, { details }),
  browserUnavailable: (message = "Browser runtime unavailable", details?: Record<string, unknown>) =>
    new AppError("BROWSER_UNAVAILABLE", message, { details }),
  mediaProviderUnavailable: (message = "Media provider is unavailable", details?: Record<string, unknown>) =>
    new AppError("MEDIA_PROVIDER_UNAVAILABLE", message, { details }),
  mediaProviderAuthRequired: (message = "Media provider authentication is required", details?: Record<string, unknown>) =>
    new AppError("MEDIA_PROVIDER_AUTH_REQUIRED", message, { details }),
  mediaQuotaExceeded: (message = "Media quota exceeded", details?: Record<string, unknown>) =>
    new AppError("MEDIA_QUOTA_EXCEEDED", message, { details }),
  mediaCostLimitExceeded: (message = "Media cost limit exceeded", details?: Record<string, unknown>) =>
    new AppError("MEDIA_COST_LIMIT_EXCEEDED", message, { details }),
  mediaJobTimeout: (message = "Media job timed out", details?: Record<string, unknown>) =>
    new AppError("MEDIA_JOB_TIMEOUT", message, { details }),
  mediaArtifactInvalid: (message = "Media artifact is invalid", details?: Record<string, unknown>) =>
    new AppError("MEDIA_ARTIFACT_INVALID", message, { details }),
  mediaStorageFailed: (message = "Media artifact storage failed", details?: Record<string, unknown>) =>
    new AppError("MEDIA_STORAGE_FAILED", message, { details }),
  mediaProviderRejected: (message = "Media provider rejected the request", details?: Record<string, unknown>) =>
    new AppError("MEDIA_PROVIDER_REJECTED", message, { details }),
  mediaProviderRateLimited: (message = "Media provider rate limit reached", details?: Record<string, unknown>) =>
    new AppError("MEDIA_PROVIDER_RATE_LIMITED", message, { details }),
  mediaTransformLimitExceeded: (message = "Image transformation limit exceeded", details?: Record<string, unknown>) =>
    new AppError("MEDIA_TRANSFORM_LIMIT_EXCEEDED", message, { details }),
  mediaSsrfBlocked: (message = "Media artifact URL is not a public address", details?: Record<string, unknown>) =>
    new AppError("MEDIA_SSRF_BLOCKED", message, { details }),
  mediaReconciliationRequired: (message = "Media provider state requires reconciliation", details?: Record<string, unknown>) =>
    new AppError("MEDIA_RECONCILIATION_REQUIRED", message, { details }),
  planInvalid: (message: string, details?: Record<string, unknown>) =>
    new AppError("PLAN_INVALID", message, { details }),
  planCycleDetected: (message = "Plan dependencies contain a cycle", details?: Record<string, unknown>) =>
    new AppError("PLAN_CYCLE_DETECTED", message, { details }),
  planStale: (message = "Plan must be revalidated", details?: Record<string, unknown>) =>
    new AppError("PLAN_STALE", message, { details }),
  planExpired: (message = "Plan has expired", details?: Record<string, unknown>) =>
    new AppError("PLAN_EXPIRED", message, { details }),
  capabilityUnavailable: (message: string, details?: Record<string, unknown>) =>
    new AppError("CAPABILITY_UNAVAILABLE", message, { details }),
  capabilityStale: (message = "Capability changed since the plan was approved", details?: Record<string, unknown>) =>
    new AppError("CAPABILITY_STALE", message, { details }),
  targetAmbiguous: (message: string, details?: Record<string, unknown>) =>
    new AppError("TARGET_AMBIGUOUS", message, { details }),
  replanRequired: (message: string, details?: Record<string, unknown>) =>
    new AppError("REPLAN_REQUIRED", message, { details }),
  policyBlocked: (message: string, details?: Record<string, unknown>) =>
    new AppError("POLICY_BLOCKED", message, { details }),
  planExecutionFailed: (message: string, details?: Record<string, unknown>) =>
    new AppError("PLAN_EXECUTION_FAILED", message, { details }),
  planTooComplex: (message: string, details?: Record<string, unknown>) =>
    new AppError("PLAN_TOO_COMPLEX", message, { details }),
  plannerLoopDetected: (message = "Planner repeated the same plan", details?: Record<string, unknown>) =>
    new AppError("PLANNER_LOOP_DETECTED", message, { details }),
  plannerUnavailable: (message = "Planner model is not available", details?: Record<string, unknown>) =>
    new AppError("PLANNER_UNAVAILABLE", message, { details }),
  mcpProtocolError: (message = "External MCP protocol error", details?: Record<string, unknown>) =>
    new AppError("MCP_PROTOCOL_ERROR", message, { details }),
  mcpConnectionError: (message = "External MCP connection failed", details?: Record<string, unknown>) =>
    new AppError("MCP_CONNECTION_ERROR", message, { details }),
  mcpAuthError: (message = "External MCP authentication failed", details?: Record<string, unknown>) =>
    new AppError("MCP_AUTH_ERROR", message, { details }),
  mcpTimeout: (message = "External MCP call timed out", details?: Record<string, unknown>) =>
    new AppError("MCP_TIMEOUT", message, { details }),
  mcpSchemaError: (message = "External MCP schema was rejected", details?: Record<string, unknown>) =>
    new AppError("MCP_SCHEMA_ERROR", message, { details }),
  mcpOutputInvalid: (message = "External MCP output does not match the schema", details?: Record<string, unknown>) =>
    new AppError("MCP_OUTPUT_INVALID", message, { details }),
  mcpServerError: (message = "External MCP server failed", details?: Record<string, unknown>) =>
    new AppError("MCP_SERVER_ERROR", message, { details }),
  mcpUnsupported: (message = "External MCP protocol is not supported", details?: Record<string, unknown>) =>
    new AppError("MCP_UNSUPPORTED", message, { details }),
  quotaExceeded: (message = "Organization quota exceeded", details?: Record<string, unknown>) =>
    new AppError("QUOTA_EXCEEDED", message, { details }),
  leaseFenced: (message = "Stale worker lease was rejected", details?: Record<string, unknown>) =>
    new AppError("LEASE_FENCED", message, { details }),
  recoveryRequired: (message = "Execution requires reconciliation", details?: Record<string, unknown>) =>
    new AppError("RECOVERY_REQUIRED", message, { details }),
  internal: (message = "Internal error", options?: AppErrorOptions) =>
    new AppError("INTERNAL", message, options),
} as const;

export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e instanceof Error) return new AppError("INTERNAL", e.message, { cause: e });
  return new AppError("INTERNAL", String(e));
}
