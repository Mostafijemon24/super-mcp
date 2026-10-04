import { Errors } from "@super-mcp/core";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import { CLOUD_LIST_LIMITS, rejectProviderUrl } from "@super-mcp/cloud";
import { normalizeCloudflareError } from "./errors.js";
import { CLOUDFLARE_API_ORIGIN } from "./scopes.js";
import type { CfAccount, CfBucket, CfDnsRecord, CfSslStatus, CfWorker, CfZone } from "./types.js";

export interface CloudflareHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
}
export interface CloudflareHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface CloudflareTransport {
  send(req: CloudflareHttpRequest): Promise<CloudflareHttpResponse>;
}

export interface CloudflareClientOptions {
  readonly transport?: CloudflareTransport;
  readonly endpoint?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly ssrf?: SafeUrlOptions;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/u;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u;

/**
 * Typed Cloudflare REST client. The origin is fixed to api.cloudflare.com.
 * There is no generic request method on the public surface, no global API key
 * header, and no script-content download.
 */
export class CloudflareApiClient {
  private readonly transport: CloudflareTransport;
  private readonly maxPages: number;
  private readonly maxItems: number;
  private readonly ssrf: SafeUrlOptions;

  constructor(options: CloudflareClientOptions = {}) {
    if (options.endpoint) throw Errors.validation("Cloudflare endpoint cannot be overridden");
    this.transport = options.transport ?? createFetchTransport();
    this.maxPages = options.maxPages ?? CLOUD_LIST_LIMITS.maxPages;
    this.maxItems = options.maxItems ?? CLOUD_LIST_LIMITS.maxItems;
    this.ssrf = { allowHosts: ["api.cloudflare.com"], ...options.ssrf };
  }

  async verifyToken(token: string): Promise<{ status: string; requestId?: string }> {
    const res = await this.send(token, "/user/tokens/verify");
    const result = (JSON.parse(res.body) as { result?: { status?: string } }).result;
    return { status: result?.status ?? "", ...(res.headers["cf-ray"] ? { requestId: res.headers["cf-ray"] } : {}) };
  }

  listAccounts(token: string): Promise<CfAccount[]> {
    return this.collect(token, "/accounts", (row) => ({ id: str(row.id), name: str(row.name) }));
  }

  listZones(token: string): Promise<CfZone[]> {
    return this.collect(token, "/zones", (row) => {
      const account = row.account as { id?: string } | undefined;
      const plan = row.plan as { name?: string } | undefined;
      const servers = Array.isArray(row.name_servers) ? row.name_servers.filter((item): item is string => typeof item === "string") : [];
      return {
        id: str(row.id),
        name: str(row.name),
        ...(str(row.status) ? { status: str(row.status) } : {}),
        ...(account?.id ? { accountId: account.id } : {}),
        ...(plan?.name ? { plan: plan.name } : {}),
        ...(servers.length > 0 ? { nameServers: servers } : {}),
      };
    });
  }

  listDnsRecords(token: string, zoneId: string): Promise<CfDnsRecord[]> {
    return this.collect(token, `/zones/${seg(zoneId, "zone")}/dns_records`, (row) => ({
      id: str(row.id),
      type: str(row.type),
      name: str(row.name),
      content: str(row.content),
      ...(typeof row.ttl === "number" ? { ttl: row.ttl } : {}),
      ...(typeof row.proxied === "boolean" ? { proxied: row.proxied } : {}),
    }));
  }

  /** Metadata only. Script source is never requested. */
  listWorkers(token: string, accountId: string): Promise<CfWorker[]> {
    return this.collect(token, `/accounts/${seg(accountId, "account")}/workers/scripts`, (row) => ({
      id: str(row.id) || str(row.name),
      name: str(row.name) || nameOf(row.id),
      ...(str(row.created_on) ? { createdOn: str(row.created_on) } : {}),
      ...(str(row.modified_on) ? { modifiedOn: str(row.modified_on) } : {}),
    }));
  }

  /** Bucket metadata only. Object contents are never requested. */
  listR2Buckets(token: string, accountId: string): Promise<CfBucket[]> {
    return this.collect(token, `/accounts/${seg(accountId, "account")}/r2/buckets`, (row) => ({
      name: str(row.name),
      ...(str(row.creation_date) ? { creationDate: str(row.creation_date) } : {}),
      ...(str(row.location) ? { location: str(row.location) } : {}),
    }), "buckets");
  }

  async sslStatus(token: string, zoneId: string): Promise<CfSslStatus> {
    const id = seg(zoneId, "zone");
    const setting = await this.send(token, `/zones/${id}/settings/ssl`);
    const packs = await this.send(token, `/zones/${id}/ssl/certificate_packs?status=all&per_page=50`);
    const mode = str((JSON.parse(setting.body) as { result?: { value?: string } }).result?.value);
    const result = (JSON.parse(packs.body) as { result?: Array<{ status?: string }> }).result ?? [];
    return {
      zoneId,
      ...(mode ? { mode } : {}),
      certificateStatuses: result.map((item) => item.status ?? "").filter(Boolean),
    };
  }

  private async collect<T extends { id?: string; name?: string }>(
    token: string,
    path: string,
    mapRow: (row: Record<string, unknown>) => T,
    wrap?: "buckets",
  ): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= this.maxPages && out.length < this.maxItems; page += 1) {
      const joiner = path.includes("?") ? "&" : "?";
      const res = await this.send(token, `${path}${joiner}page=${page}&per_page=50`);
      const body = JSON.parse(res.body) as { result?: unknown; result_info?: { total_pages?: number } };
      const rows = wrap === "buckets"
        ? ((body.result as { buckets?: Record<string, unknown>[] } | undefined)?.buckets ?? [])
        : ((body.result as Record<string, unknown>[] | undefined) ?? []);
      for (const row of rows) {
        if (out.length >= this.maxItems) return out;
        const mapped = mapRow(row);
        if (mapped.id || mapped.name) out.push(mapped);
      }
      const total = body.result_info?.total_pages ?? page;
      if (page >= total) return out;
    }
    return out;
  }

  private async send(token: string, path: string, attempt = 0): Promise<CloudflareHttpResponse> {
    rejectProviderUrl(path, "path");
    const url = new URL(`/client/v4${path.startsWith("/") ? path : `/${path}`}`, CLOUDFLARE_API_ORIGIN);
    const safe = await assertSafeUrl(url.toString(), this.ssrf);
    const res = await this.transport.send({
      url: safe.toString(),
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
      },
    });
    if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt === 0) {
      return this.send(token, path, attempt + 1);
    }
    if (res.status >= 400) throw normalizeCloudflareError(res.status, res.headers);
    return res;
  }
}

function createFetchTransport(): CloudflareTransport {
  return {
    async send(req) {
      const res = await fetch(req.url, { method: req.method, headers: req.headers, redirect: "error" });
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      return { status: res.status, headers, body: await res.text() };
    },
  };
}

function seg(value: string, label: string): string {
  rejectProviderUrl(value, label);
  const pattern = label === "zone" || label === "account" ? ID_RE : NAME_RE;
  if (!pattern.test(value)) throw Errors.validation(`Invalid Cloudflare ${label}`);
  return encodeURIComponent(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nameOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}
