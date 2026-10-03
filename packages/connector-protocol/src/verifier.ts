import { AppError } from "@super-mcp/core";
import {
  buildRequestCanonical,
  buildResponseCanonical,
  constantTimeEquals,
  hmacSign,
  sha256Hex,
} from "./canonical.js";
import { DEFAULT_MAX_SKEW_SECONDS, HEADERS, MIN_SUPPORTED_VERSION, PROTOCOL_VERSION } from "./constants.js";
import type { NonceStore } from "./nonce-store.js";

type HeaderBag = Record<string, string | string[] | undefined>;

function readHeader(headers: HeaderBag, name: string): string | undefined {
  const v = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(v)) return v[0];
  return v;
}

function assertVersion(version: string | undefined): string {
  if (!version) throw new AppError("UNAUTHORIZED", "Missing protocol version");
  if (version < MIN_SUPPORTED_VERSION || version !== PROTOCOL_VERSION) {
    throw new AppError("CONNECTOR_UPGRADE_REQUIRED", `Unsupported connector protocol version '${version}'`, {
      details: { got: version, expected: PROTOCOL_VERSION },
    });
  }
  return version;
}

function assertSkew(timestamp: number, now: number, maxSkew: number): void {
  if (!Number.isFinite(timestamp)) throw new AppError("UNAUTHORIZED", "Invalid timestamp");
  if (Math.abs(now - timestamp) > maxSkew) {
    throw new AppError("UNAUTHORIZED", "Signed message timestamp outside allowed window", {
      details: { reason: "skew" },
    });
  }
}

export interface VerifyRequestInput {
  readonly secret: string;
  readonly method: string;
  readonly path: string;
  readonly headers: HeaderBag;
  readonly rawBody: string;
  readonly nonceStore: NonceStore;
  readonly now?: number;
  readonly maxSkewSeconds?: number;
}

export interface VerifiedRequest {
  readonly connectionId: string;
  readonly version: string;
  readonly timestamp: number;
  readonly nonce: string;
}

/**
 * Verify an inbound signed request (connector side / reference connector).
 * Throws typed AppError on any failure; never reveals which check failed via
 * timing (signature compare is constant-time).
 */
export async function verifyRequest(input: VerifyRequestInput): Promise<VerifiedRequest> {
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  const maxSkew = input.maxSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS;

  const version = assertVersion(readHeader(input.headers, HEADERS.version));
  const connectionId = readHeader(input.headers, HEADERS.connection);
  const timestampRaw = readHeader(input.headers, HEADERS.timestamp);
  const nonce = readHeader(input.headers, HEADERS.nonce);
  const signature = readHeader(input.headers, HEADERS.signature);
  if (!connectionId || !timestampRaw || !nonce || !signature) {
    throw new AppError("UNAUTHORIZED", "Missing connector signature headers");
  }
  const timestamp = Number(timestampRaw);
  assertSkew(timestamp, now, maxSkew);

  const bodyHash = sha256Hex(input.rawBody);
  const canonical = buildRequestCanonical({
    version,
    method: input.method,
    path: input.path,
    connectionId,
    timestamp,
    nonce,
    bodyHash,
  });
  const expected = hmacSign(input.secret, canonical);
  if (!constantTimeEquals(signature, expected)) {
    throw new AppError("UNAUTHORIZED", "Invalid connector request signature", {
      details: { reason: "signature" },
    });
  }

  // Reserve nonce only after signature is proven valid (prevents store exhaustion).
  const fresh = await input.nonceStore.reserve(nonce, maxSkew * 2);
  if (!fresh) {
    throw new AppError("UNAUTHORIZED", "Replayed connector request nonce", {
      details: { reason: "replay" },
    });
  }

  return { connectionId, version, timestamp, nonce };
}

export interface VerifyResponseInput {
  readonly secret: string;
  readonly connectionId: string;
  readonly requestNonce: string;
  readonly status: number;
  readonly headers: HeaderBag;
  readonly rawBody: string;
  readonly now?: number;
  readonly maxSkewSeconds?: number;
}

/**
 * Verify a connector's signed response (gateway side). Binds to the request
 * nonce so a captured response cannot be replayed against a different request.
 */
export function verifyResponse(input: VerifyResponseInput): void {
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  const maxSkew = input.maxSkewSeconds ?? DEFAULT_MAX_SKEW_SECONDS;

  const versionHeader = readHeader(input.headers, HEADERS.version);
  if (!versionHeader) throw new AppError("REMOTE_ERROR", "Connector response missing protocol version");
  if (versionHeader !== PROTOCOL_VERSION) {
    throw new AppError("CONNECTOR_UPGRADE_REQUIRED", `Unsupported connector protocol version '${versionHeader}'`, {
      details: { got: versionHeader, expected: PROTOCOL_VERSION },
    });
  }
  const version = versionHeader;
  const connectionId = readHeader(input.headers, HEADERS.connection);
  const timestampRaw = readHeader(input.headers, HEADERS.timestamp);
  const signature = readHeader(input.headers, HEADERS.signature);
  if (!connectionId || !timestampRaw || !signature) {
    throw new AppError("REMOTE_ERROR", "Connector response missing signature headers");
  }
  if (!constantTimeEquals(connectionId, input.connectionId)) {
    throw new AppError("REMOTE_ERROR", "Connector response connection mismatch");
  }
  const timestamp = Number(timestampRaw);
  assertSkew(timestamp, now, maxSkew);

  const bodyHash = sha256Hex(input.rawBody);
  const canonical = buildResponseCanonical({
    version,
    connectionId,
    timestamp,
    requestNonce: input.requestNonce,
    status: input.status,
    bodyHash,
  });
  const expected = hmacSign(input.secret, canonical);
  if (!constantTimeEquals(signature, expected)) {
    throw new AppError("REMOTE_ERROR", "Invalid connector response signature", {
      details: { reason: "signature" },
    });
  }
}
