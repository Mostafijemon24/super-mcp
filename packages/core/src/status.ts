/**
 * Canonical status enums shared across the platform.
 * These map 1:1 to the states named in the Super MCP specification.
 */

/** §11 — Connection status lifecycle. */
export const ConnectionStatus = {
  NOT_CONNECTED: "NOT_CONNECTED",
  CONNECTING: "CONNECTING",
  AUTHORIZING: "AUTHORIZING",
  CONNECTED: "CONNECTED",
  DEGRADED: "DEGRADED",
  REAUTH_REQUIRED: "REAUTH_REQUIRED",
  EXPIRED: "EXPIRED",
  REVOKED: "REVOKED",
  ERROR: "ERROR",
  DISCONNECTED: "DISCONNECTED",
} as const;
export type ConnectionStatus = (typeof ConnectionStatus)[keyof typeof ConnectionStatus];

/** §108 — Task engine states. */
export const TaskStatus = {
  QUEUED: "QUEUED",
  PLANNING: "PLANNING",
  WAITING_FOR_INPUT: "WAITING_FOR_INPUT",
  WAITING_FOR_APPROVAL: "WAITING_FOR_APPROVAL",
  RUNNING: "RUNNING",
  VERIFYING: "VERIFYING",
  COMPLETED: "COMPLETED",
  PARTIALLY_COMPLETED: "PARTIALLY_COMPLETED",
  FAILED: "FAILED",
  ROLLED_BACK: "ROLLED_BACK",
  CANCELLED: "CANCELLED",
} as const;
export type TaskStatus = (typeof TaskStatus)[keyof typeof TaskStatus];

/** §172 — Provider health status. */
export const ProviderStatus = {
  HEALTHY: "HEALTHY",
  DEGRADED: "DEGRADED",
  AUTH_REQUIRED: "AUTH_REQUIRED",
  RATE_LIMITED: "RATE_LIMITED",
  UNAVAILABLE: "UNAVAILABLE",
  DISABLED: "DISABLED",
} as const;
export type ProviderStatus = (typeof ProviderStatus)[keyof typeof ProviderStatus];

/** §215 — Policy engine decisions. */
export const PolicyDecision = {
  ALLOW: "ALLOW",
  DENY: "DENY",
  REQUIRE_APPROVAL: "REQUIRE_APPROVAL",
  REQUIRE_REAUTH: "REQUIRE_REAUTH",
  REQUIRE_SCOPE: "REQUIRE_SCOPE",
} as const;
export type PolicyDecision = (typeof PolicyDecision)[keyof typeof PolicyDecision];

/** §181 — Tool risk annotations. */
export const ToolRisk = {
  READ_ONLY: "READ_ONLY",
  WRITE: "WRITE",
  DESTRUCTIVE: "DESTRUCTIVE",
  HIGH_RISK: "HIGH_RISK",
} as const;
export type ToolRisk = (typeof ToolRisk)[keyof typeof ToolRisk];
