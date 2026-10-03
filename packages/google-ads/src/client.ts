import { AppError, Errors } from "@super-mcp/core";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import {
  GOOGLE_ADS_API_HOST,
  resolveApiVersion,
} from "./api-version.js";
import { normalizeGoogleAdsError } from "./errors.js";

/**
 * Transport abstraction (§12) so the client can talk to the real Google Ads API
 * over HTTPS in production, or to a deterministic fixture in CONTRACT tests —
 * through the exact same request-building, header, SSRF, and error-normalization
 * path. There is NO generic `request(url)` surface exposed to tools (§43): every
 * call is a specific, typed method against the fixed Google host.
 */
export interface GoogleAdsHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}
export interface GoogleAdsHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface GoogleAdsTransport {
  send(req: GoogleAdsHttpRequest): Promise<GoogleAdsHttpResponse>;
}

export interface GoogleAdsClientOptions {
  /** Provider-level developer token (§6). NOT a tenant credential. */
  readonly developerToken: string;
  readonly apiVersion?: string;
  readonly transport?: GoogleAdsTransport;
  readonly ssrf?: SafeUrlOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

/** Per-call authorization/customer context. */
export interface GoogleAdsCallContext {
  readonly accessToken: string;
  readonly customerId: string;
  /** The MCC/login customer id, required when operating on a child account. */
  readonly loginCustomerId?: string;
}

export interface GoogleAdsResult<T = unknown> {
  readonly data: T;
  /** Google's `request-id` response header, for audit correlation (§28). */
  readonly requestId?: string;
}

export interface CampaignMutateOperation {
  readonly update: Record<string, unknown>;
  readonly updateMask: string;
}

export interface BudgetMutateOperation {
  readonly update: Record<string, unknown>;
  readonly updateMask: string;
}

const CUSTOMER_ID_RE = /^\d{1,15}$/;

function digitsOnly(customerId: string): string {
  return customerId.replace(/-/g, "");
}

/** Default transport: global fetch, redirects disabled (SSRF), byte-capped. */
function createFetchTransport(maxBytes: number): GoogleAdsTransport {
  return {
    async send(req: GoogleAdsHttpRequest): Promise<GoogleAdsHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
        redirect: "error",
        ...(req.signal ? { signal: req.signal } : {}),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        throw Errors.remoteError(`Google Ads response exceeded ${maxBytes} bytes`);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body: new TextDecoder().decode(buf) };
    },
  };
}

/**
 * Typed Google Ads API client. Each method:
 *  1. builds a URL against the FIXED Google host + pinned API version,
 *  2. SSRF-validates it (locked to the Google host — no arbitrary destinations),
 *  3. attaches auth + developer-token + login-customer-id headers,
 *  4. captures Google's request-id for audit correlation,
 *  5. normalizes any error envelope to a typed AppError.
 */
export class GoogleAdsClient {
  private readonly developerToken: string;
  private readonly apiVersion: string;
  private readonly transport: GoogleAdsTransport;
  private readonly ssrf: SafeUrlOptions;
  private readonly timeoutMs: number;

  constructor(options: GoogleAdsClientOptions) {
    if (!options.developerToken) {
      throw Errors.internal("GoogleAdsClient requires a developer token");
    }
    this.developerToken = options.developerToken;
    this.apiVersion = resolveApiVersion(options.apiVersion);
    const maxBytes = options.maxResponseBytes ?? 5_000_000;
    this.transport = options.transport ?? createFetchTransport(maxBytes);
    // Lock outbound calls to the Google Ads host only.
    this.ssrf = {
      allowHosts: ["googleads.googleapis.com"],
      ...options.ssrf,
    };
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  get version(): string {
    return this.apiVersion;
  }

  /** GET /vXX/customers:listAccessibleCustomers */
  async listAccessibleCustomers(accessToken: string): Promise<GoogleAdsResult> {
    return this.request({
      path: `/${this.apiVersion}/customers:listAccessibleCustomers`,
      method: "GET",
      accessToken,
    });
  }

  /** POST /vXX/customers/{customerId}/googleAds:search (GAQL) */
  async search(
    ctx: GoogleAdsCallContext,
    query: string,
    options?: { pageToken?: string; pageSize?: number },
  ): Promise<GoogleAdsResult> {
    const cid = this.assertCustomerId(ctx.customerId);
    const body: Record<string, unknown> = { query };
    if (options?.pageToken) body.pageToken = options.pageToken;
    if (options?.pageSize) body.pageSize = options.pageSize;
    return this.request({
      path: `/${this.apiVersion}/customers/${cid}/googleAds:search`,
      method: "POST",
      accessToken: ctx.accessToken,
      ...(ctx.loginCustomerId ? { loginCustomerId: ctx.loginCustomerId } : {}),
      body: JSON.stringify(body),
    });
  }

  /** POST /vXX/customers/{customerId}/campaigns:mutate */
  async mutateCampaigns(
    ctx: GoogleAdsCallContext,
    operations: readonly CampaignMutateOperation[],
    options?: { partialFailure?: boolean; validateOnly?: boolean },
  ): Promise<GoogleAdsResult> {
    const cid = this.assertCustomerId(ctx.customerId);
    return this.request({
      path: `/${this.apiVersion}/customers/${cid}/campaigns:mutate`,
      method: "POST",
      accessToken: ctx.accessToken,
      ...(ctx.loginCustomerId ? { loginCustomerId: ctx.loginCustomerId } : {}),
      body: JSON.stringify({
        operations,
        partialFailure: options?.partialFailure ?? false,
        validateOnly: options?.validateOnly ?? false,
      }),
    });
  }

  /** POST /vXX/customers/{customerId}/campaignBudgets:mutate */
  async mutateCampaignBudgets(
    ctx: GoogleAdsCallContext,
    operations: readonly BudgetMutateOperation[],
    options?: { partialFailure?: boolean; validateOnly?: boolean },
  ): Promise<GoogleAdsResult> {
    const cid = this.assertCustomerId(ctx.customerId);
    return this.request({
      path: `/${this.apiVersion}/customers/${cid}/campaignBudgets:mutate`,
      method: "POST",
      accessToken: ctx.accessToken,
      ...(ctx.loginCustomerId ? { loginCustomerId: ctx.loginCustomerId } : {}),
      body: JSON.stringify({
        operations,
        partialFailure: options?.partialFailure ?? false,
        validateOnly: options?.validateOnly ?? false,
      }),
    });
  }

  private assertCustomerId(customerId: string): string {
    const cid = digitsOnly(customerId);
    if (!CUSTOMER_ID_RE.test(cid)) {
      throw Errors.validation(`Malformed Google Ads customer id '${customerId}'`);
    }
    return cid;
  }

  private async request(input: {
    path: string;
    method: string;
    accessToken: string;
    loginCustomerId?: string;
    body?: string;
  }): Promise<GoogleAdsResult> {
    const url = await assertSafeUrl(GOOGLE_ADS_API_HOST + input.path, this.ssrf);
    const headers: Record<string, string> = {
      authorization: `Bearer ${input.accessToken}`,
      "developer-token": this.developerToken,
      "content-type": "application/json",
      accept: "application/json",
    };
    if (input.loginCustomerId) {
      headers["login-customer-id"] = digitsOnly(input.loginCustomerId);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: GoogleAdsHttpResponse;
    try {
      res = await this.transport.send({
        url: url.toString(),
        method: input.method,
        headers,
        ...(input.body !== undefined ? { body: input.body } : {}),
        signal: controller.signal,
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (controller.signal.aborted) {
        throw Errors.timeout(`Google Ads API did not respond within ${this.timeoutMs}ms`);
      }
      throw Errors.providerUnavailable(
        `Google Ads request failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      clearTimeout(timer);
    }

    const requestId = res.headers["request-id"];
    let parsed: unknown;
    try {
      parsed = res.body.length > 0 ? JSON.parse(res.body) : {};
    } catch {
      throw Errors.remoteError("Google Ads API returned a non-JSON body", {
        ...(requestId ? { googleRequestId: requestId } : {}),
      });
    }

    if (res.status >= 400) {
      throw normalizeGoogleAdsError(res.status, parsed, requestId);
    }
    return { data: parsed, ...(requestId ? { requestId } : {}) };
  }
}
