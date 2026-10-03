/**
 * Super MCP ↔ connector wire protocol constants.
 *
 * The protocol is versioned so that the gateway and a deployed connector can
 * negotiate compatibility. A connector that is too old to understand the
 * current protocol MUST be told to upgrade (CONNECTOR_UPGRADE_REQUIRED) rather
 * than silently mis-signing requests.
 */

/** Current wire protocol version. Bump on breaking canonicalization changes. */
export const PROTOCOL_VERSION = "1" as const;

/** Lowest protocol version this gateway still accepts from a connector. */
export const MIN_SUPPORTED_VERSION = "1" as const;

/**
 * The complete set of protocol versions this gateway understands. Version
 * compatibility is resolved deterministically against this set (see version.ts):
 *  - advertised version in the set  → OK
 *  - advertised major < min(set)    → CONNECTOR_UPGRADE_REQUIRED (connector too old)
 *  - otherwise (incl. major > max)  → PROTOCOL_VERSION_UNSUPPORTED (gateway can't speak it)
 */
export const SUPPORTED_PROTOCOL_VERSIONS = ["1"] as const;

/**
 * Canonical capability identifiers a connector may advertise at pairing / in
 * site.info. Capabilities are negotiated, not assumed: a tool that needs a
 * capability the connection did not advertise fails with CAPABILITY_NOT_SUPPORTED.
 */
export const CONNECTOR_CAPABILITIES = {
  SITE_INFO: "site.info",
  HEALTH_CHECK: "health.check",
  REPAIR_APPLY: "repair.apply",
  HEARTBEAT: "heartbeat",
} as const;
export type ConnectorCapability = (typeof CONNECTOR_CAPABILITIES)[keyof typeof CONNECTOR_CAPABILITIES];

/**
 * Frozen protocol-level error codes (contract §). These are the ONLY codes a
 * connector may return in an error envelope; the client maps them to typed
 * AppErrors. Adding a code is a protocol change.
 */
export const CONNECTOR_ERROR_CODES = [
  "INVALID",
  "NOT_SUPPORTED",
  "UNAUTHORIZED",
  "UPGRADE_REQUIRED",
  "RATE_LIMITED",
  "INTERNAL",
] as const;
export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number];

/** Default allowed clock skew for signed messages (seconds). */
export const DEFAULT_MAX_SKEW_SECONDS = 300;

/** Canonical-string domain separators (must match the PHP connector). */
export const REQUEST_DOMAIN = "SMCP/1/REQUEST";
export const RESPONSE_DOMAIN = "SMCP/1/RESPONSE";

/** Wire header names (case-insensitive on receipt). */
export const HEADERS = {
  version: "x-smcp-version",
  connection: "x-smcp-connection",
  timestamp: "x-smcp-timestamp",
  nonce: "x-smcp-nonce",
  signature: "x-smcp-signature",
} as const;
