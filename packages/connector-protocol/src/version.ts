import { AppError } from "@super-mcp/core";
import { SUPPORTED_PROTOCOL_VERSIONS } from "./constants.js";

/**
 * Deterministic protocol-version compatibility (Phase 8.5 freeze).
 *
 * The gateway resolves an advertised connector protocol version to exactly one
 * outcome, so clients can rely on stable, actionable errors:
 *   - supported            → { ok: true }
 *   - older than we accept  → CONNECTOR_UPGRADE_REQUIRED (the connector must upgrade)
 *   - otherwise unsupported → PROTOCOL_VERSION_UNSUPPORTED (this gateway cannot speak it)
 */

export type VersionOutcomeCode = "CONNECTOR_UPGRADE_REQUIRED" | "PROTOCOL_VERSION_UNSUPPORTED";

export type ProtocolCompatibility =
  | { readonly ok: true; readonly version: string }
  | { readonly ok: false; readonly code: VersionOutcomeCode; readonly message: string };

function major(version: string): number {
  const first = version.split(".")[0] ?? "";
  const n = Number.parseInt(first, 10);
  return Number.isFinite(n) ? n : NaN;
}

const SUPPORTED_MAJORS = SUPPORTED_PROTOCOL_VERSIONS.map(major);
const MIN_MAJOR = Math.min(...SUPPORTED_MAJORS);
const MAX_MAJOR = Math.max(...SUPPORTED_MAJORS);

export function checkProtocolCompatibility(advertised: string | undefined): ProtocolCompatibility {
  if (!advertised) {
    return {
      ok: false,
      code: "PROTOCOL_VERSION_UNSUPPORTED",
      message: "Missing protocol version",
    };
  }
  if ((SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(advertised)) {
    return { ok: true, version: advertised };
  }
  const got = major(advertised);
  if (Number.isNaN(got)) {
    return {
      ok: false,
      code: "PROTOCOL_VERSION_UNSUPPORTED",
      message: `Malformed protocol version '${advertised}'`,
    };
  }
  if (got < MIN_MAJOR) {
    return {
      ok: false,
      code: "CONNECTOR_UPGRADE_REQUIRED",
      message: `Connector protocol v${advertised} is older than the minimum supported (v${MIN_MAJOR}). Upgrade the connector.`,
    };
  }
  // got > MAX_MAJOR, or same major but an unknown minor we don't list.
  return {
    ok: false,
    code: "PROTOCOL_VERSION_UNSUPPORTED",
    message: `Connector protocol v${advertised} is not supported (supported: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}).`,
  };
}

/** Throw the deterministic typed AppError, or return the accepted version. */
export function assertProtocolCompatibility(advertised: string | undefined): string {
  const result = checkProtocolCompatibility(advertised);
  if (result.ok) return result.version;
  throw new AppError(result.code, result.message, {
    details: { advertised: advertised ?? null, supported: SUPPORTED_PROTOCOL_VERSIONS },
  });
}

export { MAX_MAJOR as MAX_SUPPORTED_MAJOR, MIN_MAJOR as MIN_SUPPORTED_MAJOR };
