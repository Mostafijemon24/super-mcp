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
