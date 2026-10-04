import { AppError, Errors } from "@super-mcp/core";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import { META_GRAPH_API_HOST, resolveApiVersion } from "./api-version.js";
import { normalizeMetaError } from "./errors.js";

/**
 * Transport abstraction (§6) so the client can talk to the real Graph API over
 * HTTPS in production, or to a deterministic fixture in CONTRACT tests — through
 * the exact same URL-building, header, SSRF, pagination and error-normalization
 * path. There is NO generic `request(url)` / `graph.query` surface exposed to
 * tools (§47): every call is a specific, typed method against the fixed Meta host.
 */
export interface MetaHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}
export interface MetaHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface MetaTransport {
  send(req: MetaHttpRequest): Promise<MetaHttpResponse>;
}

export interface MetaClientOptions {
  readonly apiVersion?: string;
  readonly transport?: MetaTransport;
  readonly ssrf?: SafeUrlOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  /** Max pages to follow for a single cursor-paginated collection (§43). */
  readonly maxPages?: number;
  /** Max total items returned from a single cursor-paginated collection. */
  readonly maxItems?: number;
}

export interface MetaResult<T = unknown> {
  readonly data: T;
  /** Meta's `x-fb-trace-id` / body `fbtrace_id`, for audit correlation (§63). */
  readonly fbtraceId?: string;
  /** Sanitized rate-limit usage headers, when present (§43). */
  readonly usage?: Record<string, string>;
}

const ACCOUNT_ID_RE = /^\d{1,20}$/u;
const NODE_ID_RE = /^\d{1,25}$/u;

/** Default transport: global fetch, redirects disabled (SSRF), byte-capped. */
function createFetchTransport(maxBytes: number): MetaTransport {
  return {
    async send(req: MetaHttpRequest): Promise<MetaHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
        redirect: "error",
        ...(req.signal ? { signal: req.signal } : {}),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        throw Errors.remoteError(`Meta response exceeded ${maxBytes} bytes`);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body: new TextDecoder().decode(buf) };
    },
  };
}

const USAGE_HEADERS = [
  "x-business-use-case-usage",
  "x-app-usage",
  "x-ad-account-usage",
];

interface Paging {
  cursors?: { after?: string };
  next?: string;
}

/**
 * Typed Meta Marketing API client. Each method:
 *  1. builds a URL against the FIXED Graph host + pinned API version,
 *  2. SSRF-validates it (locked to the Meta host — no arbitrary destinations),
 *  3. attaches the bearer token in the Authorization header (never in the URL),
 *  4. captures fbtrace_id + rate-limit usage for audit/observability,
 *  5. normalizes any error envelope to a typed AppError.
 */
export class MetaMarketingClient {
  private readonly apiVersion: string;
  private readonly transport: MetaTransport;
  private readonly ssrf: SafeUrlOptions;
  private readonly timeoutMs: number;
  private readonly maxPages: number;
  private readonly maxItems: number;

  constructor(options: MetaClientOptions = {}) {
    this.apiVersion = resolveApiVersion(options.apiVersion);
    const maxBytes = options.maxResponseBytes ?? 5_000_000;
    this.transport = options.transport ?? createFetchTransport(maxBytes);
    // Lock outbound calls to the Graph API host only (§48).
    this.ssrf = { allowHosts: ["graph.facebook.com"], ...options.ssrf };
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxPages = options.maxPages ?? 20;
    this.maxItems = options.maxItems ?? 5_000;
  }

  get version(): string {
    return this.apiVersion;
  }

  // ── Identity / token lifecycle ─────────────────────────────────────────────

  /**
   * Exchange a short-lived token for a long-lived one (§32). Meta does NOT use
   * refresh tokens; this exchange extends a user token to ~60 days. Requires the
   * provider-level app id + secret (never a tenant credential).
   */
  async exchangeForLongLivedToken(
    shortLivedToken: string,
    appId: string,
    appSecret: string,
  ): Promise<{ accessToken: string; expiresIn: number }> {
    const res = await this.request({
      path: `/${this.apiVersion}/oauth/access_token`,
      method: "GET",
      query: {
        grant_type: "fb_exchange_token",
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: shortLivedToken,
      },
    });
    const data = res.data as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw Errors.providerUnavailable("Meta token exchange returned no access_token");
    }
    return { accessToken: data.access_token, expiresIn: data.expires_in ?? 0 };
  }

  /** GET /me — minimal identity probe for health checks (§45). */
  async getMe(accessToken: string): Promise<MetaResult> {
    return this.request({
      path: `/${this.apiVersion}/me`,
      method: "GET",
      accessToken,
      query: { fields: "id,name" },
    });
  }

  // ── Discovery ──────────────────────────────────────────────────────────────

  async listBusinesses(accessToken: string): Promise<MetaResult<Array<Record<string, unknown>>>> {
    return this.getCollection(accessToken, `/${this.apiVersion}/me/businesses`, {
      fields: "id,name,verification_status",
    });
  }

  async listAdAccounts(accessToken: string): Promise<MetaResult<Array<Record<string, unknown>>>> {
    return this.getCollection(accessToken, `/${this.apiVersion}/me/adaccounts`, {
      fields: "account_id,id,name,currency,timezone_name,account_status,business",
    });
  }

  async listBusinessAdAccounts(
    accessToken: string,
    businessId: string,
    edge: "owned_ad_accounts" | "client_ad_accounts" = "owned_ad_accounts",
  ): Promise<MetaResult<Array<Record<string, unknown>>>> {
    const id = this.assertNodeId(businessId, "business");
    return this.getCollection(accessToken, `/${this.apiVersion}/${id}/${edge}`, {
      fields: "account_id,id,name,currency,timezone_name,account_status",
    });
  }

  async getAdAccount(accessToken: string, actId: string): Promise<MetaResult> {
    const act = this.assertActId(actId);
    return this.request({
      path: `/${this.apiVersion}/${act}`,
      method: "GET",
      accessToken,
      query: { fields: "account_id,id,name,currency,timezone_name,account_status,business" },
    });
  }

  // ── Campaign / ad set / ad reads ───────────────────────────────────────────

  async listCampaigns(accessToken: string, actId: string): Promise<MetaResult<Array<Record<string, unknown>>>> {
    const act = this.assertActId(actId);
    return this.getCollection(accessToken, `/${this.apiVersion}/${act}/campaigns`, {
      fields:
        "id,name,status,effective_status,objective,daily_budget,lifetime_budget",
    });
  }

  async getCampaign(accessToken: string, campaignId: string): Promise<MetaResult> {
    const id = this.assertNodeId(campaignId, "campaign");
    return this.request({
      path: `/${this.apiVersion}/${id}`,
      method: "GET",
      accessToken,
      query: {
        fields:
          "id,name,status,effective_status,objective,daily_budget,lifetime_budget,account_id",
      },
    });
  }

  async listAdSets(accessToken: string, actId: string): Promise<MetaResult<Array<Record<string, unknown>>>> {
    const act = this.assertActId(actId);
    return this.getCollection(accessToken, `/${this.apiVersion}/${act}/adsets`, {
      fields:
        "id,name,status,effective_status,campaign_id,optimization_goal,billing_event,daily_budget,lifetime_budget",
    });
  }

  async getAdSet(accessToken: string, adsetId: string): Promise<MetaResult> {
    const id = this.assertNodeId(adsetId, "adset");
    return this.request({
      path: `/${this.apiVersion}/${id}`,
      method: "GET",
      accessToken,
      query: {
        fields:
          "id,name,status,effective_status,account_id,campaign_id,optimization_goal,billing_event,daily_budget,lifetime_budget",
      },
    });
  }

  async listAds(accessToken: string, actId: string): Promise<MetaResult<Array<Record<string, unknown>>>> {
    const act = this.assertActId(actId);
    return this.getCollection(accessToken, `/${this.apiVersion}/${act}/ads`, {
      fields: "id,name,status,effective_status,adset_id,campaign_id,creative",
    });
  }

  async getAd(accessToken: string, adId: string): Promise<MetaResult> {
    const id = this.assertNodeId(adId, "ad");
    return this.request({
      path: `/${this.apiVersion}/${id}`,
      method: "GET",
      accessToken,
      query: { fields: "id,name,status,effective_status,account_id,adset_id,campaign_id,creative" },
    });
  }

  // ── Insights ───────────────────────────────────────────────────────────────

  /** GET /{object}/insights with pre-validated params (§15). */
  async getInsights(
    accessToken: string,
    objectId: string,
    params: Record<string, string>,
  ): Promise<MetaResult<Array<Record<string, unknown>>>> {
    const id = objectId.startsWith("act_")
      ? this.assertActId(objectId)
      : this.assertNodeId(objectId, "object");
    return this.getCollection(accessToken, `/${this.apiVersion}/${id}/insights`, params);
  }

  // ── Mutations ──────────────────────────────────────────────────────────────

  /**
   * POST /{node-id} with an allowlisted field set (§20–§23). The caller is
   * responsible for having already read current state, resolved budget ownership,
   * and passed policy/approval. `fields` is a pre-validated, narrow map.
   */
  async updateNode(
    accessToken: string,
    nodeId: string,
    fields: Record<string, string>,
  ): Promise<MetaResult> {
    const id = nodeId.startsWith("act_")
      ? this.assertActId(nodeId)
      : this.assertNodeId(nodeId, "node");
    const body = new URLSearchParams(fields).toString();
    return this.request({
      path: `/${this.apiVersion}/${id}`,
      method: "POST",
      accessToken,
      body,
      contentType: "application/x-www-form-urlencoded",
    });
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private assertActId(actId: string): string {
    const bare = actId.startsWith("act_") ? actId.slice(4) : actId;
    if (!ACCOUNT_ID_RE.test(bare)) {
      throw Errors.validation(`Malformed Meta ad account id '${actId}'`);
    }
    return `act_${bare}`;
  }

  private assertNodeId(id: string, kind: string): string {
    if (!NODE_ID_RE.test(id)) {
      throw Errors.validation(`Malformed Meta ${kind} id '${id}'`);
    }
    return id;
  }

  /**
   * Cursor-paginated GET. Follows `paging.cursors.after` (NOT the raw `next` URL,
   * which echoes the access token) up to a hard page/item cap so a single call can
   * never run away (§43). Each page is a fresh, SSRF-validated request.
   */
  private async getCollection(
    accessToken: string,
    path: string,
    query: Record<string, string>,
  ): Promise<MetaResult<Array<Record<string, unknown>>>> {
    const items: Array<Record<string, unknown>> = [];
    let after: string | undefined;
    let fbtraceId: string | undefined;
    let usage: Record<string, string> | undefined;

    for (let page = 0; page < this.maxPages; page += 1) {
      const res = await this.request({
        path,
        method: "GET",
        accessToken,
        query: { ...query, limit: query.limit ?? "100", ...(after ? { after } : {}) },
      });
      fbtraceId = res.fbtraceId ?? fbtraceId;
      usage = res.usage ?? usage;
      const payload = res.data as { data?: Array<Record<string, unknown>>; paging?: Paging };
      for (const row of payload.data ?? []) {
        items.push(row);
        if (items.length >= this.maxItems) {
          return this.result(items, fbtraceId, usage);
        }
      }
      after = payload.paging?.cursors?.after;
      if (!after || !payload.paging?.next) break;
    }
    return this.result(items, fbtraceId, usage);
  }

  private result(
    data: Array<Record<string, unknown>>,
    fbtraceId?: string,
    usage?: Record<string, string>,
  ): MetaResult<Array<Record<string, unknown>>> {
    return {
      data,
      ...(fbtraceId ? { fbtraceId } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  private async request(input: {
    path: string;
    method: string;
    accessToken?: string;
    query?: Record<string, string>;
    body?: string;
    contentType?: string;
  }): Promise<MetaResult> {
    const url = new URL(META_GRAPH_API_HOST + input.path);
    for (const [k, v] of Object.entries(input.query ?? {})) {
      url.searchParams.set(k, v);
    }
    const safe = await assertSafeUrl(url.toString(), this.ssrf);

    const headers: Record<string, string> = { accept: "application/json" };
    if (input.accessToken) headers.authorization = `Bearer ${input.accessToken}`;
    if (input.contentType) headers["content-type"] = input.contentType;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: MetaHttpResponse;
    try {
      res = await this.transport.send({
        url: safe.toString(),
        method: input.method,
        headers,
        ...(input.body !== undefined ? { body: input.body } : {}),
        signal: controller.signal,
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (controller.signal.aborted) {
        throw Errors.timeout(`Meta API did not respond within ${this.timeoutMs}ms`);
      }
      throw Errors.providerUnavailable(
        `Meta request failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      clearTimeout(timer);
    }

    const fbtraceId = res.headers["x-fb-trace-id"];
    const usage: Record<string, string> = {};
    for (const h of USAGE_HEADERS) {
      if (res.headers[h]) usage[h] = res.headers[h]!;
    }

    let parsed: unknown;
    try {
      parsed = res.body.length > 0 ? JSON.parse(res.body) : {};
    } catch {
      throw Errors.remoteError("Meta API returned a non-JSON body", {
        ...(fbtraceId ? { fbtraceId } : {}),
      });
    }

    if (res.status >= 400) {
      throw normalizeMetaError(res.status, parsed, fbtraceId);
    }
    const bodyTrace = (parsed as { fbtrace_id?: string }).fbtrace_id;
    return {
      data: parsed,
      ...(fbtraceId ?? bodyTrace ? { fbtraceId: fbtraceId ?? bodyTrace } : {}),
      ...(Object.keys(usage).length > 0 ? { usage } : {}),
    };
  }
}
