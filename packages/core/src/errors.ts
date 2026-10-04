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
    case "INTERNAL":
      return 500;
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
  internal: (message = "Internal error", options?: AppErrorOptions) =>
    new AppError("INTERNAL", message, options),
} as const;

export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e instanceof Error) return new AppError("INTERNAL", e.message, { cause: e });
  return new AppError("INTERNAL", String(e));
}
