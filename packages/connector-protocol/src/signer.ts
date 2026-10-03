import { buildRequestCanonical, buildResponseCanonical, generateNonce, hmacSign, sha256Hex } from "./canonical.js";
import { HEADERS, PROTOCOL_VERSION } from "./constants.js";

export interface SignRequestInput {
  readonly secret: string;
  readonly connectionId: string;
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  /** Override for tests. */
  readonly now?: number;
  readonly nonce?: string;
}

export interface SignedRequest {
  readonly headers: Record<string, string>;
  readonly rawBody: string;
  readonly nonce: string;
  readonly timestamp: number;
}

/** Produce the raw body + signed headers for an outbound connector request. */
export function signRequest(input: SignRequestInput): SignedRequest {
  const rawBody = JSON.stringify(input.body ?? {});
  const timestamp = Math.floor((input.now ?? Date.now()) / 1000);
  const nonce = input.nonce ?? generateNonce();
  const bodyHash = sha256Hex(rawBody);
  const canonical = buildRequestCanonical({
    version: PROTOCOL_VERSION,
    method: input.method,
    path: input.path,
    connectionId: input.connectionId,
    timestamp,
    nonce,
    bodyHash,
  });
  const signature = hmacSign(input.secret, canonical);
  return {
    rawBody,
    nonce,
    timestamp,
    headers: {
      "content-type": "application/json",
      [HEADERS.version]: PROTOCOL_VERSION,
      [HEADERS.connection]: input.connectionId,
      [HEADERS.timestamp]: String(timestamp),
      [HEADERS.nonce]: nonce,
      [HEADERS.signature]: signature,
    },
  };
}

export interface SignResponseInput {
  readonly secret: string;
  readonly connectionId: string;
  readonly requestNonce: string;
  readonly status: number;
  readonly body: unknown;
  readonly now?: number;
}

export interface SignedResponse {
  readonly headers: Record<string, string>;
  readonly rawBody: string;
  readonly timestamp: number;
}

/** Sign a connector response, binding it to the originating request nonce. */
export function signResponse(input: SignResponseInput): SignedResponse {
  const rawBody = JSON.stringify(input.body ?? {});
  const timestamp = Math.floor((input.now ?? Date.now()) / 1000);
  const bodyHash = sha256Hex(rawBody);
  const canonical = buildResponseCanonical({
    version: PROTOCOL_VERSION,
    connectionId: input.connectionId,
    timestamp,
    requestNonce: input.requestNonce,
    status: input.status,
    bodyHash,
  });
  const signature = hmacSign(input.secret, canonical);
  return {
    rawBody,
    timestamp,
    headers: {
      "content-type": "application/json",
      [HEADERS.version]: PROTOCOL_VERSION,
      [HEADERS.connection]: input.connectionId,
      [HEADERS.timestamp]: String(timestamp),
      [HEADERS.signature]: signature,
    },
  };
}
