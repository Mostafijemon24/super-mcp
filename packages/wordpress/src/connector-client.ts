import { AppError, Errors } from "@super-mcp/core";
import { signRequest, verifyResponse } from "@super-mcp/connector-protocol";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import { CONNECTOR_EXECUTE_PATH } from "./operations.js";

/**
 * Transport abstraction so the client can talk to a real WordPress site over
 * HTTPS in production, or to an in-process reference connector in tests — both
 * through the exact same signing/verification path.
 */
export interface ConnectorHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal?: AbortSignal;
}
export interface ConnectorHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface ConnectorTransport {
  send(req: ConnectorHttpRequest): Promise<ConnectorHttpResponse>;
}

export interface WordPressConnectorClientOptions {
  readonly transport?: ConnectorTransport;
  readonly ssrf?: SafeUrlOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export interface ConnectorCallInput {
  readonly connectionId: string;
  readonly siteUrl: string;
  readonly secret: string;
  readonly op: string;
  readonly params?: Record<string, unknown>;
}

interface ConnectorEnvelope {
  ok?: boolean;
  data?: unknown;
  error?: { code?: string; message?: string };
}

/** Default transport: global fetch, redirects disabled (SSRF hardening), byte-capped. */
function createFetchTransport(maxBytes: number): ConnectorTransport {
  return {
    async send(req: ConnectorHttpRequest): Promise<ConnectorHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        redirect: "error", // a redirect could point at an internal host → refuse
        ...(req.signal ? { signal: req.signal } : {}),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        throw Errors.remoteError(`Connector response exceeded ${maxBytes} bytes`);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body: new TextDecoder().decode(buf) };
    },
  };
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}

function mapConnectorError(code: string | undefined, message: string): AppError {
  switch (code) {
    case "NOT_SUPPORTED":
      return Errors.capabilityNotSupported(message);
    case "INVALID":
      return Errors.validation(message);
    case "UNAUTHORIZED":
      return Errors.unauthorized(message);
    case "UPGRADE_REQUIRED":
      return Errors.connectorUpgradeRequired(message);
    case "RATE_LIMITED":
      return new AppError("RATE_LIMITED", message);
    default:
      return Errors.remoteError(message);
  }
}

/**
 * Typed, signed client for a single WordPress connector. Every call:
 *  1. SSRF-validates the target URL (no private/loopback/metadata destinations),
 *  2. HMAC-signs the request (timestamp + nonce),
 *  3. verifies the connector's signed response (bound to the request nonce),
 *  4. maps connector error envelopes to typed AppErrors.
 * A 2xx HTTP status alone is NEVER treated as proof of success — the response
 * signature and the `ok` envelope flag must both hold.
 */
export class WordPressConnectorClient {
  private readonly transport: ConnectorTransport;
  private readonly ssrf: SafeUrlOptions;
  private readonly timeoutMs: number;

  constructor(options: WordPressConnectorClientOptions = {}) {
    const maxBytes = options.maxResponseBytes ?? 1_000_000;
    this.transport = options.transport ?? createFetchTransport(maxBytes);
    this.ssrf = options.ssrf ?? {};
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async call(input: ConnectorCallInput): Promise<unknown> {
    const endpoint = joinUrl(input.siteUrl, CONNECTOR_EXECUTE_PATH);
    const url = await assertSafeUrl(endpoint, this.ssrf);

    const signed = signRequest({
      secret: input.secret,
      connectionId: input.connectionId,
      method: "POST",
      path: url.pathname,
      body: { op: input.op, params: input.params ?? {} },
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: ConnectorHttpResponse;
    try {
      res = await this.transport.send({
        url: url.toString(),
        method: "POST",
        headers: signed.headers,
        body: signed.rawBody,
        signal: controller.signal,
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (controller.signal.aborted) {
        throw Errors.timeout(`Connector did not respond within ${this.timeoutMs}ms`);
      }
      throw Errors.remoteError(
        `Connector request failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      clearTimeout(timer);
    }

    // Verify response integrity/authenticity BEFORE trusting its body.
    verifyResponse({
      secret: input.secret,
      connectionId: input.connectionId,
      requestNonce: signed.nonce,
      status: res.status,
      headers: res.headers,
      rawBody: res.body,
    });

    let envelope: ConnectorEnvelope;
    try {
      envelope = JSON.parse(res.body) as ConnectorEnvelope;
    } catch {
      throw Errors.remoteError("Connector returned a non-JSON body");
    }

    if (res.status >= 400 || envelope.ok === false) {
      throw mapConnectorError(
        envelope.error?.code,
        envelope.error?.message ?? `Connector op '${input.op}' failed (status ${res.status})`,
      );
    }
    if (envelope.ok !== true) {
      throw Errors.remoteError("Connector response missing success envelope");
    }
    return envelope.data;
  }
}
