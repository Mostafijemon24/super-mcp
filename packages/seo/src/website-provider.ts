import { TenantCache } from "./cache.js";
import { SafeFetcher, type SafeFetchOptions } from "./fetcher.js";
import { parseHtmlSeo, parseRobots, parseSitemap, type ParsedRobots, type ParsedSitemap } from "./parsers.js";
import { CheckState, SourceType, type DataSource, type SEOPage } from "./types.js";
import { assertWithinWebsite, normalizeUrl } from "./url.js";

/**
 * WebsiteSEOProvider — DATA COLLECTION ONLY (§4, §6). It fetches public website
 * artifacts (HTML / robots.txt / sitemap) through the SSRF-safe, domain-bound
 * fetcher and normalizes them into SEO DTOs. It performs NO analysis and NO
 * mutation. For authenticated/WordPress-specific inspection, the SEO layer reuses
 * the existing WordPress provider (§34) — this provider is for public signals.
 */

export interface CollectContext {
  readonly organizationId: string;
  /** The selected website (domain binding anchor). */
  readonly site: URL;
}

export interface WebsiteSEOProviderDeps {
  readonly fetcher?: SafeFetcher;
  readonly cache?: TenantCache;
  /** Fetch options applied to every request (test DNS resolver / http allowance). */
  readonly fetchOptions?: Pick<SafeFetchOptions, "allowHttp" | "resolver" | "allowHosts">;
  readonly pageTtlMs?: number;
  readonly robotsTtlMs?: number;
  readonly sitemapTtlMs?: number;
}

export interface RobotsResult {
  readonly url: string;
  readonly state: CheckState;
  readonly status?: number;
  readonly parsed?: ParsedRobots;
  readonly source: DataSource;
}

export interface SitemapResult {
  readonly url: string;
  readonly state: CheckState;
  readonly status?: number;
  readonly parsed?: ParsedSitemap;
  readonly source: DataSource;
}

export class WebsiteSEOProvider {
  private readonly fetcher: SafeFetcher;
  private readonly cache: TenantCache;
  private readonly fetchOptions: Pick<SafeFetchOptions, "allowHttp" | "resolver" | "allowHosts">;
  private readonly pageTtlMs: number;
  private readonly robotsTtlMs: number;
  private readonly sitemapTtlMs: number;

  constructor(deps: WebsiteSEOProviderDeps = {}) {
    this.fetcher = deps.fetcher ?? new SafeFetcher();
    this.cache = deps.cache ?? new TenantCache();
    this.fetchOptions = deps.fetchOptions ?? {};
    this.pageTtlMs = deps.pageTtlMs ?? 10 * 60_000;
    this.robotsTtlMs = deps.robotsTtlMs ?? 30 * 60_000;
    this.sitemapTtlMs = deps.sitemapTtlMs ?? 30 * 60_000;
  }

  /** Analyze a single page. The URL MUST be within the selected website (§14, §51). */
  async analyzePage(ctx: CollectContext, requestedUrl: string): Promise<SEOPage> {
    // Domain binding (maps to target_not_allowed at the service/tool boundary).
    assertWithinWebsite(requestedUrl, ctx.site.toString());
    const key = TenantCache.key(ctx.organizationId, "page", normalizeUrl(requestedUrl).toString());

    const cached = await this.cache.getOrLoad(key, this.pageTtlMs, async () => {
      const res = await this.fetcher.fetch(requestedUrl, {
        method: "GET",
        bindToSite: ctx.site,
        expectContentTypes: ["text/html", "application/xhtml"],
        ...this.fetchOptions,
      });
      const finalUrl = new URL(res.finalUrl);
      const parsed = parseHtmlSeo(res.body, finalUrl);
      const xRobots = res.headers["x-robots-tag"];
      const { indexable, reasons } = computeIndexability(res.status, parsed.robotsMeta, xRobots);
      const page: Omit<SEOPage, "source"> = {
        url: requestedUrl,
        finalUrl: res.finalUrl,
        httpStatus: res.status,
        ...(parsed.title !== undefined ? { title: parsed.title, titleLength: parsed.title.length } : {}),
        ...(parsed.metaDescription !== undefined
          ? { metaDescription: parsed.metaDescription, metaDescriptionLength: parsed.metaDescription.length }
          : {}),
        ...(parsed.canonical !== undefined ? { canonical: parsed.canonical } : {}),
        ...(parsed.robotsMeta !== undefined ? { robotsMeta: parsed.robotsMeta } : {}),
        ...(xRobots !== undefined ? { xRobotsTag: xRobots } : {}),
        h1: parsed.h1,
        headingOutline: parsed.headingOutline,
        hreflang: parsed.hreflang,
        openGraph: parsed.openGraph,
        twitter: parsed.twitter,
        structuredData: parsed.structuredData,
        images: parsed.images,
        internalLinks: parsed.internalLinks,
        externalLinks: parsed.externalLinks,
        wordCount: parsed.wordCount,
        indexable,
        indexabilityReasons: reasons,
      };
      return page;
    });

    return { ...cached.value, source: toSource(SourceType.WEBSITE_HTML, cached) };
  }

  /** Fetch + parse robots.txt for the selected website (§19). */
  async getRobots(ctx: CollectContext): Promise<RobotsResult> {
    const robotsUrl = new URL("/robots.txt", ctx.site).toString();
    const key = TenantCache.key(ctx.organizationId, "robots", robotsUrl);
    const cached = await this.cache.getOrLoad(key, this.robotsTtlMs, async () => {
      const res = await this.fetcher.fetch(robotsUrl, { method: "GET", bindToSite: ctx.site, ...this.fetchOptions });
      if (res.status >= 400) return { status: res.status, state: CheckState.FAIL as CheckState };
      return { status: res.status, state: CheckState.PASS as CheckState, parsed: parseRobots(res.body) };
    });
    const v = cached.value as { status?: number; state: CheckState; parsed?: ParsedRobots };
    return {
      url: robotsUrl,
      state: v.state,
      ...(v.status !== undefined ? { status: v.status } : {}),
      ...(v.parsed ? { parsed: v.parsed } : {}),
      source: toSource(SourceType.ROBOTS_TXT, cached),
    };
  }

  /** Fetch + parse a sitemap (§18). The sitemap URL must be within the site. */
  async getSitemap(ctx: CollectContext, sitemapUrl: string): Promise<SitemapResult> {
    assertWithinWebsite(sitemapUrl, ctx.site.toString());
    const normalized = normalizeUrl(sitemapUrl).toString();
    const key = TenantCache.key(ctx.organizationId, "sitemap", normalized);
    const cached = await this.cache.getOrLoad(key, this.sitemapTtlMs, async () => {
      const res = await this.fetcher.fetch(normalized, {
        method: "GET",
        bindToSite: ctx.site,
        ...this.fetchOptions,
      });
      if (res.status >= 400) return { status: res.status, state: CheckState.FAIL as CheckState };
      const ct = (res.headers["content-type"] ?? "").toLowerCase();
      const looksXml = ct.includes("xml") || res.body.trim().startsWith("<");
      if (!looksXml) {
        return { status: res.status, state: CheckState.WARN as CheckState };
      }
      const parsed = parseSitemap(res.body);
      return {
        status: res.status,
        state: (parsed.kind === "unknown" ? CheckState.FAIL : CheckState.PASS) as CheckState,
        parsed,
      };
    });
    const v = cached.value as { status?: number; state: CheckState; parsed?: ParsedSitemap };
    return {
      url: normalized,
      state: v.state,
      ...(v.status !== undefined ? { status: v.status } : {}),
      ...(v.parsed ? { parsed: v.parsed } : {}),
      source: toSource(SourceType.SITEMAP_XML, cached),
    };
  }

  /** Discover sitemap URLs from robots.txt, falling back to /sitemap.xml. */
  async discoverSitemaps(ctx: CollectContext): Promise<string[]> {
    const robots = await this.getRobots(ctx);
    const fromRobots = (robots.parsed?.sitemaps ?? []).filter((s) => {
      try {
        return normalizeUrl(s).hostname.endsWith(ctx.site.hostname.replace(/^www\./, ""));
      } catch {
        return false;
      }
    });
    if (fromRobots.length > 0) return fromRobots;
    return [new URL("/sitemap.xml", ctx.site).toString()];
  }
}

/** Technical indexability from HTTP status + robots meta + X-Robots-Tag (§17). */
export function computeIndexability(
  status: number,
  robotsMeta: string | undefined,
  xRobotsTag: string | undefined,
): { indexable: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (status >= 400) reasons.push(`HTTP ${status}`);
  const noindexMeta = /\bnoindex\b/i.test(robotsMeta ?? "");
  const noindexHeader = /\bnoindex\b/i.test(xRobotsTag ?? "");
  if (noindexMeta) reasons.push("meta robots: noindex");
  if (noindexHeader) reasons.push("X-Robots-Tag: noindex");
  const indexable = status < 400 && !noindexMeta && !noindexHeader;
  if (indexable) reasons.push("no noindex directive; 2xx/3xx status");
  return { indexable, reasons };
}

function toSource(
  type: SourceType,
  cached: { fetchedAt: string; stale: boolean; fromCache: boolean },
): DataSource {
  return {
    type,
    observedAt: cached.fetchedAt,
    ...(cached.fromCache ? { cachedAt: cached.fetchedAt } : {}),
    ...(cached.stale ? { stale: true } : {}),
  };
}
