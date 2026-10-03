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
  | "APPROVAL_REQUIRED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "CAPABILITY_NOT_SUPPORTED"
  | "EXTERNAL_CREDENTIAL_REQUIRED"
  | "STRICT_MODE_STOP"
  | "VERIFICATION_FAILED"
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
      return 403;
    case "CONNECTION_REQUIRED":
    case "APPROVAL_REQUIRED":
      return 428;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
      return 409;
    case "VALIDATION":
      return 422;
    case "RATE_LIMITED":
      return 429;
    case "PROVIDER_UNAVAILABLE":
      return 502;
    case "CAPABILITY_NOT_SUPPORTED":
    case "EXTERNAL_CREDENTIAL_REQUIRED":
    case "STRICT_MODE_STOP":
      return 400;
    case "VERIFICATION_FAILED":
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
  approvalRequired: (message = "Approval required for this operation", details?: Record<string, unknown>) =>
    new AppError("APPROVAL_REQUIRED", message, { details }),
  unauthorized: (message = "Not authorized", options?: AppErrorOptions) =>
    new AppError("UNAUTHORIZED", message, options),
  notFound: (message = "Not found", options?: AppErrorOptions) =>
    new AppError("NOT_FOUND", message, options),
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
  internal: (message = "Internal error", options?: AppErrorOptions) =>
    new AppError("INTERNAL", message, options),
} as const;

export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e instanceof Error) return new AppError("INTERNAL", e.message, { cause: e });
  return new AppError("INTERNAL", String(e));
}
