import { z } from "zod";
import { AppError, Errors, ProviderStatus } from "@super-mcp/core";
import type { ProviderDefinition } from "@super-mcp/registry";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import { normalizeGoogleError } from "./search-console.js";
import { PAGESPEED_API_HOST, PAGESPEED_PROVIDER_ID } from "./scopes.js";

/**
 * PageSpeed Insights provider (§22). The API KEY is PROVIDER configuration (not a
 * tenant credential) and is never exposed to the AI host or logged. When no key is
 * configured the provider is UNAVAILABLE and tools return a typed error — results
 * are NEVER faked (§5, §22, §57). Lighthouse/field values are reported with source
 * + timestamp and are NOT presented as Google Search rankings (§22).
 */

export const PAGESPEED_STRATEGIES = ["MOBILE", "DESKTOP"] as const;
export type PageSpeedStrategy = (typeof PAGESPEED_STRATEGIES)[number];

export const pageSpeedProvider: ProviderDefinition = {
  id: PAGESPEED_PROVIDER_ID,
  name: "PageSpeed Insights",
  version: "1.0.0",
  category: "SEO",
  capabilities: ["seo.performance.read"],
  requiredCredentials: ["pagespeed-api-key"],
  documentation: "docs/SEO_PROVIDERS.md",
};

export interface PsHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly signal?: AbortSignal;
}
export interface PsHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}
export interface PageSpeedTransport {
  send(req: PsHttpRequest): Promise<PsHttpResponse>;
}

function createFetchTransport(maxBytes: number): PageSpeedTransport {
  return {
    async send(req: PsHttpRequest): Promise<PsHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        redirect: "error",
        ...(req.signal ? { signal: req.signal } : {}),
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) throw Errors.remoteError(`PageSpeed response exceeded ${maxBytes} bytes`);
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      return { status: res.status, headers, body: new TextDecoder().decode(buf) };
    },
  };
}

export interface PageSpeedClientOptions {
  /** Provider API key (not a tenant credential). */
  readonly apiKey: string;
  readonly transport?: PageSpeedTransport;
  readonly ssrf?: SafeUrlOptions;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export interface NormalizedPerformance {
  readonly url: string;
  readonly strategy: PageSpeedStrategy;
  readonly performanceScore?: number;
  readonly lab: {
    readonly lcpMs?: number;
    readonly cls?: number;
    readonly fcpMs?: number;
    readonly ttfbMs?: number;
    readonly tbtMs?: number;
  };
  readonly field: {
    readonly lcpMs?: number;
    readonly cls?: number;
    readonly inpMs?: number;
    readonly fcpMs?: number;
  };
  readonly observedAt: string;
  readonly lighthouseVersion?: string;
}

export class PageSpeedClient {
  private readonly apiKey: string;
  private readonly transport: PageSpeedTransport;
  private readonly ssrf: SafeUrlOptions;
  private readonly timeoutMs: number;

  constructor(options: PageSpeedClientOptions) {
    if (!options.apiKey) throw Errors.internal("PageSpeedClient requires an API key");
    this.apiKey = options.apiKey;
    const maxBytes = options.maxResponseBytes ?? 8_000_000;
    this.transport = options.transport ?? createFetchTransport(maxBytes);
    this.ssrf = { allowHosts: ["www.googleapis.com"], ...options.ssrf };
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  async runPageSpeed(targetUrl: string, strategy: PageSpeedStrategy): Promise<NormalizedPerformance> {
    const url = new URL(PAGESPEED_API_HOST + "/pagespeedonline/v5/runPagespeed");
    url.searchParams.set("url", targetUrl);
    url.searchParams.set("strategy", strategy);
    url.searchParams.set("category", "PERFORMANCE");
    url.searchParams.set("key", this.apiKey);
    const safe = await assertSafeUrl(url.toString(), this.ssrf);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: PsHttpResponse;
    try {
      res = await this.transport.send({
        url: safe.toString(),
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (controller.signal.aborted) throw Errors.timeout(`PageSpeed did not respond within ${this.timeoutMs}ms`);
      throw Errors.providerUnavailable(`PageSpeed request failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
    let parsed: unknown;
    try {
      parsed = res.body.length > 0 ? JSON.parse(res.body) : {};
    } catch {
      throw Errors.remoteError("PageSpeed returned a non-JSON body");
    }
    if (res.status >= 400) throw normalizeGoogleError(res.status, parsed, "pagespeed");
    return normalizePageSpeed(targetUrl, strategy, parsed);
  }
}

const auditNum = (audits: Record<string, unknown> | undefined, id: string): number | undefined => {
  const a = audits?.[id];
  if (typeof a === "object" && a !== null && "numericValue" in a) {
    const v = (a as { numericValue?: unknown }).numericValue;
    return typeof v === "number" ? v : undefined;
  }
  return undefined;
};

const fieldNum = (metrics: Record<string, unknown> | undefined, id: string): number | undefined => {
  const m = metrics?.[id];
  if (typeof m === "object" && m !== null && "percentile" in m) {
    const v = (m as { percentile?: unknown }).percentile;
    return typeof v === "number" ? v : undefined;
  }
  return undefined;
};

export function normalizePageSpeed(url: string, strategy: PageSpeedStrategy, data: unknown): NormalizedPerformance {
  const schema = z.object({
    lighthouseResult: z
      .object({
        lighthouseVersion: z.string().optional(),
        categories: z.object({ performance: z.object({ score: z.number().nullable().optional() }).optional() }).optional(),
        audits: z.record(z.unknown()).optional(),
      })
      .optional(),
    loadingExperience: z.object({ metrics: z.record(z.unknown()).optional() }).optional(),
  });
  const parsed = schema.safeParse(data);
  const lh = parsed.success ? parsed.data.lighthouseResult : undefined;
  const audits = lh?.audits;
  const field = parsed.success ? parsed.data.loadingExperience?.metrics : undefined;
  const score = lh?.categories?.performance?.score;

  const clsRaw = auditNum(audits, "cumulative-layout-shift");
  const fieldCls = fieldNum(field, "CUMULATIVE_LAYOUT_SHIFT_SCORE");
  return {
    url,
    strategy,
    ...(typeof score === "number" ? { performanceScore: Math.round(score * 100) } : {}),
    lab: {
      ...(auditNum(audits, "largest-contentful-paint") !== undefined
        ? { lcpMs: auditNum(audits, "largest-contentful-paint") }
        : {}),
      ...(clsRaw !== undefined ? { cls: clsRaw } : {}),
      ...(auditNum(audits, "first-contentful-paint") !== undefined
        ? { fcpMs: auditNum(audits, "first-contentful-paint") }
        : {}),
      ...(auditNum(audits, "server-response-time") !== undefined
        ? { ttfbMs: auditNum(audits, "server-response-time") }
        : {}),
      ...(auditNum(audits, "total-blocking-time") !== undefined
        ? { tbtMs: auditNum(audits, "total-blocking-time") }
        : {}),
    },
    field: {
      ...(fieldNum(field, "LARGEST_CONTENTFUL_PAINT_MS") !== undefined
        ? { lcpMs: fieldNum(field, "LARGEST_CONTENTFUL_PAINT_MS") }
        : {}),
      ...(fieldCls !== undefined ? { cls: fieldCls / 100 } : {}),
      ...(fieldNum(field, "INTERACTION_TO_NEXT_PAINT") !== undefined
        ? { inpMs: fieldNum(field, "INTERACTION_TO_NEXT_PAINT") }
        : {}),
      ...(fieldNum(field, "FIRST_CONTENTFUL_PAINT_MS") !== undefined
        ? { fcpMs: fieldNum(field, "FIRST_CONTENTFUL_PAINT_MS") }
        : {}),
    },
    observedAt: new Date().toISOString(),
    ...(lh?.lighthouseVersion ? { lighthouseVersion: lh.lighthouseVersion } : {}),
  };
}

/** Provider status based on configuration (§5, §22). */
export function pageSpeedStatus(configured: boolean): ProviderStatus {
  return configured ? ProviderStatus.HEALTHY : ProviderStatus.UNAVAILABLE;
}
