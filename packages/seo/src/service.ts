import { ConnectionStatus, Errors } from "@super-mcp/core";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import type { Connection, ConnectionAccount, ConnectionManager } from "@super-mcp/connections";
import {
  buildIndexation,
  generatePageFindings,
  generateRobotsFindings,
  generateSitemapFindings,
  planActions,
} from "./engine.js";
import { computeSeoScore } from "./scoring.js";
import { SeoErrors } from "./errors.js";
import {
  SEARCH_CONSOLE_OAUTH_SCOPE,
  SEARCH_CONSOLE_PROVIDER_ID,
} from "./scopes.js";
import {
  buildSearchAnalyticsBody,
  parseSearchAnalytics,
  parseSites,
  SearchConsolePropertyResolver,
  type ScProperty,
  type ScRow,
  type SearchAnalyticsInput,
  type SearchConsoleClient,
} from "./search-console.js";
import type { PageSpeedClient, PageSpeedStrategy } from "./pagespeed.js";
import {
  CheckState,
  FindingCategory,
  SourceType,
  type IndexationResult,
  type SEOActionPlan,
  type SEOFinding,
  type SEOPage,
  type SEOScore,
} from "./types.js";
import { WebsiteSEOProvider } from "./website-provider.js";
import { normalizeUrl } from "./url.js";

/**
 * SeoService — the server-side brain of the SEO vertical. It orchestrates DATA
 * COLLECTION (WebsiteSEOProvider / Search Console / PageSpeed), ANALYSIS
 * (SEOAnalysisEngine), and PLANNING, while keeping those responsibilities
 * separate (§4). It performs NO website mutation (§32). All provider work is
 * composed here, centrally (§35) — tools never call providers directly.
 */

/** An org-owned website reference (resolved via a tenant-scoped resolver). */
export interface SeoWebsiteRef {
  readonly id: string;
  readonly url: string;
  readonly organizationId: string;
}

/**
 * Injectable, tenant-scoped website resolver (§6, §34, §49). The gateway backs
 * this with the existing RLS-protected `websites` table — a website from another
 * org is invisible, so cross-tenant access returns NOT_FOUND. Tests use an
 * in-memory implementation.
 */
export interface WebsiteResolver {
  get(principal: Principal, websiteId: string): Promise<SeoWebsiteRef | undefined>;
  list(principal: Principal): Promise<SeoWebsiteRef[]>;
}

export interface SeoServiceDeps {
  readonly websites: WebsiteResolver;
  readonly website: WebsiteSEOProvider;
  readonly connections?: ConnectionManager;
  readonly searchConsole?: SearchConsoleClient;
  readonly pageSpeed?: PageSpeedClient;
  readonly authz?: AuthorizationService;
  readonly scProviderId?: string;
}

interface SearchConsoleAccount extends ConnectionAccount {
  readonly properties?: readonly ScProperty[];
  readonly selectedProperty?: string;
  readonly discoveredAt?: string;
}

export interface ScResolvedTarget {
  readonly connection: Connection;
  readonly accessToken: string;
  readonly property: ScProperty;
}

export class SeoService {
  private readonly authz: AuthorizationService;
  private readonly scProviderId: string;

  constructor(private readonly deps: SeoServiceDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.scProviderId = deps.scProviderId ?? SEARCH_CONSOLE_PROVIDER_ID;
  }

  // ── Website resolution (tenant-scoped, domain binding anchor) ───────────────

  async listWebsites(principal: Principal): Promise<SeoWebsiteRef[]> {
    this.authz.requirePermission(principal, "seo.website.read");
    return this.deps.websites.list(principal);
  }

  private async resolveWebsite(principal: Principal, websiteId: string): Promise<{ ref: SeoWebsiteRef; site: URL }> {
    const ref = await this.deps.websites.get(principal, websiteId);
    if (!ref) throw Errors.notFound(`Website '${websiteId}' not found`);
    return { ref, site: normalizeUrl(ref.url) };
  }

  // ── Page analysis + website audit (COLLECT → ANALYZE) ───────────────────────

  async analyzePage(principal: Principal, websiteId: string, url?: string): Promise<SEOPage> {
    this.authz.requirePermission(principal, "seo.page.read");
    const { ref, site } = await this.resolveWebsite(principal, websiteId);
    const target = url ?? site.toString();
    try {
      return await this.deps.website.analyzePage({ organizationId: ref.organizationId, site }, target);
    } catch (e) {
      throw this.mapTargetError(e, site.hostname);
    }
  }

  async auditWebsite(
    principal: Principal,
    websiteId: string,
    url?: string,
  ): Promise<{
    websiteId: string;
    page: SEOPage;
    score: SEOScore;
    findings: SEOFinding[];
    indexation: IndexationResult;
    robots: { url: string; state: CheckState };
    sitemaps: Array<{ url: string; state: CheckState }>;
    sources: SourceType[];
  }> {
    this.authz.requirePermission(principal, "seo.audit.read");
    const { ref, site } = await this.resolveWebsite(principal, websiteId);
    const ctx = { organizationId: ref.organizationId, site };
    const target = url ?? site.toString();

    const page = await this.safeCollect(() => this.deps.website.analyzePage(ctx, target), site.hostname);
    const robots = await this.deps.website.getRobots(ctx);
    const sitemapUrls = await this.deps.website.discoverSitemaps(ctx);
    const sitemapResults = [];
    for (const su of sitemapUrls.slice(0, 3)) {
      sitemapResults.push(await this.deps.website.getSitemap(ctx, su));
    }

    const findings = [
      ...generatePageFindings(websiteId, page),
      ...generateRobotsFindings(websiteId, robots),
      ...sitemapResults.flatMap((s) => generateSitemapFindings(websiteId, s)),
    ];
    const score = computeSeoScore(page);
    const indexation = buildIndexation(page);

    return {
      websiteId,
      page,
      score,
      findings,
      indexation,
      robots: { url: robots.url, state: robots.state },
      sitemaps: sitemapResults.map((s) => ({ url: s.url, state: s.state })),
      sources: [SourceType.WEBSITE_HTML, SourceType.ROBOTS_TXT, SourceType.SITEMAP_XML],
    };
  }

  async websiteHealth(principal: Principal, websiteId: string, url?: string): Promise<Record<string, unknown>> {
    this.authz.requirePermission(principal, "seo.website.read");
    const { ref, site } = await this.resolveWebsite(principal, websiteId);
    const ctx = { organizationId: ref.organizationId, site };
    const page = await this.safeCollect(() => this.deps.website.analyzePage(ctx, url ?? site.toString()), site.hostname);
    const robots = await this.deps.website.getRobots(ctx);
    const sitemaps = await this.deps.website.discoverSitemaps(ctx);
    const sitemap = await this.deps.website.getSitemap(ctx, sitemaps[0]!);

    const scAvailable = await this.searchConsoleAvailable(principal);
    return {
      websiteId,
      url: page.finalUrl,
      https: page.finalUrl.startsWith("https:") ? CheckState.PASS : CheckState.FAIL,
      httpStatus: page.httpStatus,
      title: page.title ? CheckState.PASS : CheckState.FAIL,
      metaDescription: page.metaDescription ? CheckState.PASS : CheckState.FAIL,
      headings: page.h1.length === 1 ? CheckState.PASS : page.h1.length === 0 ? CheckState.FAIL : CheckState.WARN,
      canonical: page.canonical ? CheckState.PASS : CheckState.WARN,
      robots: robots.state,
      sitemap: sitemap.state,
      indexability: page.indexable ? CheckState.PASS : CheckState.FAIL,
      structuredData:
        page.structuredData.length === 0
          ? CheckState.WARN
          : page.structuredData.every((s) => s.valid)
            ? CheckState.PASS
            : CheckState.FAIL,
      internalLinks: page.internalLinks.length > 0 ? CheckState.PASS : CheckState.WARN,
      // Checks requiring providers we may not have → UNKNOWN, never a fake PASS (§13).
      performance: this.deps.pageSpeed ? CheckState.UNKNOWN : CheckState.UNKNOWN,
      brokenLinks: CheckState.UNKNOWN,
      searchConsole: scAvailable ? CheckState.PASS : CheckState.UNKNOWN,
      score: computeSeoScore(page),
      sources: [SourceType.WEBSITE_HTML, SourceType.ROBOTS_TXT, SourceType.SITEMAP_XML],
    };
  }

  // ── Focused checks (all derived from collected evidence) ────────────────────

  async technicalCheck(principal: Principal, websiteId: string, url?: string): Promise<Record<string, unknown>> {
    this.authz.requirePermission(principal, "seo.technical.read");
    const page = await this.collectPage(principal, websiteId, url, "seo.technical.read");
    return {
      url: page.finalUrl,
      httpStatus: page.httpStatus,
      https: page.finalUrl.startsWith("https:"),
      canonical: page.canonical ?? null,
      robotsMeta: page.robotsMeta ?? null,
      xRobotsTag: page.xRobotsTag ?? null,
      indexable: page.indexable,
      indexabilityReasons: page.indexabilityReasons,
      hreflang: page.hreflang,
      source: page.source,
    };
  }

  async metaCheck(principal: Principal, websiteId: string, url?: string): Promise<Record<string, unknown>> {
    const page = await this.collectPage(principal, websiteId, url, "seo.meta.read");
    return {
      url: page.finalUrl,
      title: page.title ?? null,
      titleLength: page.titleLength ?? null,
      metaDescription: page.metaDescription ?? null,
      metaDescriptionLength: page.metaDescriptionLength ?? null,
      canonical: page.canonical ?? null,
      robotsMeta: page.robotsMeta ?? null,
      openGraph: page.openGraph,
      twitter: page.twitter,
      findings: generatePageFindings(websiteId, page).filter((f) => f.category === FindingCategory.META),
      source: page.source,
    };
  }

  async indexationCheck(principal: Principal, websiteId: string, url?: string): Promise<IndexationResult> {
    const page = await this.collectPage(principal, websiteId, url, "seo.indexation.read");
    // Phase 10: observed Google indexation requires a Search Console lookup; left
    // UNKNOWN here unless a future integration supplies it (§17 — never inferred).
    return buildIndexation(page);
  }

  async robotsCheck(principal: Principal, websiteId: string): Promise<Record<string, unknown>> {
    this.authz.requirePermission(principal, "seo.robots.read");
    const { ref, site } = await this.resolveWebsite(principal, websiteId);
    const robots = await this.deps.website.getRobots({ organizationId: ref.organizationId, site });
    return {
      url: robots.url,
      state: robots.state,
      ...(robots.status !== undefined ? { status: robots.status } : {}),
      groups: robots.parsed?.groups ?? [],
      sitemaps: robots.parsed?.sitemaps ?? [],
      errors: robots.parsed?.errors ?? [],
      findings: generateRobotsFindings(websiteId, robots),
      source: robots.source,
    };
  }

  async sitemapCheck(principal: Principal, websiteId: string, sitemapUrl?: string): Promise<Record<string, unknown>> {
    this.authz.requirePermission(principal, "seo.sitemap.read");
    const { ref, site } = await this.resolveWebsite(principal, websiteId);
    const ctx = { organizationId: ref.organizationId, site };
    const su = sitemapUrl ?? (await this.deps.website.discoverSitemaps(ctx))[0]!;
    const sitemap = await this.safeCollect(() => this.deps.website.getSitemap(ctx, su), site.hostname);
    return {
      url: sitemap.url,
      state: sitemap.state,
      ...(sitemap.status !== undefined ? { status: sitemap.status } : {}),
      kind: sitemap.parsed?.kind ?? "unknown",
      urlCount: sitemap.parsed?.count ?? 0,
      truncated: sitemap.parsed?.truncated ?? false,
      errors: sitemap.parsed?.errors ?? [],
      findings: generateSitemapFindings(websiteId, sitemap),
      source: sitemap.source,
    };
  }

  async structuredDataCheck(principal: Principal, websiteId: string, url?: string): Promise<Record<string, unknown>> {
    const page = await this.collectPage(principal, websiteId, url, "seo.structured_data.read");
    return {
      url: page.finalUrl,
      items: page.structuredData,
      // Separate schema validity from search-engine eligibility (§20).
      schemaValidity: page.structuredData.every((s) => s.valid) ? CheckState.PASS : CheckState.FAIL,
      searchEngineEligibility: CheckState.UNKNOWN,
      note: "VALID_SCHEMA is reported; SEARCH_ENGINE_ELIGIBILITY is not evaluated in Phase 10.",
      findings: generatePageFindings(websiteId, page).filter((f) => f.category === FindingCategory.STRUCTURED_DATA),
      source: page.source,
    };
  }

  async internalLinksCheck(principal: Principal, websiteId: string, url?: string): Promise<Record<string, unknown>> {
    const page = await this.collectPage(principal, websiteId, url, "seo.internal_links.read");
    return {
      url: page.finalUrl,
      internalLinkCount: page.internalLinks.length,
      externalLinkCount: page.externalLinks.length,
      internalLinks: page.internalLinks.slice(0, 200),
      // Orphan/broken-link detection requires a bounded crawl (not run here) — the
      // single-page heuristic is labeled as such (§21).
      heuristic: "single-page analysis; orphan/broken-link detection requires a bounded crawl",
      findings: generatePageFindings(websiteId, page).filter((f) => f.category === FindingCategory.INTERNAL_LINKS),
      source: page.source,
    };
  }

  async performanceCheck(
    principal: Principal,
    websiteId: string,
    url?: string,
    strategy: PageSpeedStrategy = "MOBILE",
  ): Promise<Record<string, unknown>> {
    this.authz.requirePermission(principal, "seo.performance.read");
    const { site } = await this.resolveWebsite(principal, websiteId);
    if (!this.deps.pageSpeed) throw SeoErrors.providerNotConfigured("pagespeed");
    const target = url ?? site.toString();
    // Domain binding: never let the AI run PageSpeed on an arbitrary site (§14, §41).
    const normalized = this.assertWithinSite(target, site);
    const perf = await this.deps.pageSpeed.runPageSpeed(normalized.toString(), strategy);
    return {
      ...perf,
      source: { type: SourceType.PAGESPEED, observedAt: perf.observedAt, ...(perf.lighthouseVersion ? { providerVersion: perf.lighthouseVersion } : {}) },
      note: "Lab/field performance metrics. These are not Google Search rankings.",
    };
  }

  async actionPlan(principal: Principal, websiteId: string, url?: string): Promise<SEOActionPlan> {
    this.authz.requirePermission(principal, "seo.action.plan");
    const audit = await this.auditWebsite(principal, websiteId, url);
    return planActions(websiteId, audit.findings);
  }

  // ── Search Console (§23–§28) ────────────────────────────────────────────────

  async listScConnections(
    principal: Principal,
  ): Promise<Array<{ connectionId: string; status: string; displayName?: string; selectedProperty?: string }>> {
    this.authz.requirePermission(principal, "seo.search_console.read");
    const cm = this.requireConnections();
    const conns = await cm.listAccounts(principal.organizationId, this.scProviderId);
    return conns.map((c) => {
      const account = c.account as SearchConsoleAccount | undefined;
      return {
        connectionId: c.id,
        status: c.status,
        ...(account?.displayName ? { displayName: account.displayName } : {}),
        ...(account?.selectedProperty ? { selectedProperty: account.selectedProperty } : {}),
      };
    });
  }

  async discoverProperties(principal: Principal, connectionId: string): Promise<ScProperty[]> {
    this.authz.requirePermission(principal, "seo.search_console.read");
    const cm = this.requireConnections();
    const client = this.requireSc();
    const connection = await this.requireScConnection(principal, connectionId);
    const token = await cm.getAccessToken(connection.id, principal.organizationId);
    const properties = parseSites(await client.listSites(token));
    const prev = connection.account as SearchConsoleAccount | undefined;
    const account: SearchConsoleAccount = {
      accountId: prev?.accountId ?? properties[0]?.siteUrl ?? "unresolved",
      ...(prev?.displayName ? { displayName: prev.displayName } : {}),
      properties,
      discoveredAt: new Date().toISOString(),
      ...(prev?.selectedProperty ? { selectedProperty: prev.selectedProperty } : {}),
    };
    await cm.updateAccount(connection.id, principal.organizationId, account as unknown as Connection["account"]);
    return properties;
  }

  async selectProperty(
    principal: Principal,
    connectionId: string,
    propertyUrl: string,
  ): Promise<{ connectionId: string; selectedProperty: string }> {
    this.authz.requirePermission(principal, "seo.search_console.read");
    const cm = this.requireConnections();
    const connection = await this.requireScConnection(principal, connectionId);
    const account = connection.account as SearchConsoleAccount | undefined;
    const property = SearchConsolePropertyResolver.resolve(account?.properties ?? [], propertyUrl);
    const next: SearchConsoleAccount = {
      accountId: account?.accountId ?? property.siteUrl,
      ...(account?.displayName ? { displayName: account.displayName } : {}),
      ...(account?.properties ? { properties: account.properties } : {}),
      ...(account?.discoveredAt ? { discoveredAt: account.discoveredAt } : {}),
      selectedProperty: property.siteUrl,
    };
    await cm.updateAccount(connection.id, principal.organizationId, next as unknown as Connection["account"]);
    return { connectionId: connection.id, selectedProperty: property.siteUrl };
  }

  private async resolveScTarget(
    principal: Principal,
    selector: { connectionId?: string; propertyUrl?: string },
  ): Promise<ScResolvedTarget> {
    const cm = this.requireConnections();
    const connection = await this.resolveScConnectionId(principal, selector.connectionId);
    this.assertScScope(connection);
    const account = connection.account as SearchConsoleAccount | undefined;
    let properties = account?.properties ?? [];
    if (properties.length === 0) {
      properties = await this.discoverProperties(principal, connection.id);
    }
    const requested = selector.propertyUrl ?? account?.selectedProperty;
    const property = SearchConsolePropertyResolver.resolve(properties, requested);
    const accessToken = await cm.getAccessToken(connection.id, principal.organizationId);
    return { connection, accessToken, property };
  }

  async scQueries(
    principal: Principal,
    selector: { connectionId?: string; propertyUrl?: string },
    input: SearchAnalyticsInput,
  ): Promise<{ property: string; rows: Array<Record<string, unknown>>; source: Record<string, unknown> }> {
    this.authz.requirePermission(principal, "seo.search_console.read");
    const target = await this.resolveScTarget(principal, selector);
    const body = buildSearchAnalyticsBody({ ...input, dimensions: ["query"] });
    const data = await this.requireSc().searchAnalytics(target.accessToken, target.property.siteUrl, body);
    const { rows } = parseSearchAnalytics(data);
    return {
      property: target.property.siteUrl,
      rows: rows.map((r) => this.rowToObject(r, ["query"])),
      source: { type: SourceType.GOOGLE_SEARCH_CONSOLE, observedAt: new Date().toISOString() },
    };
  }

  async scPages(
    principal: Principal,
    selector: { connectionId?: string; propertyUrl?: string },
    input: SearchAnalyticsInput,
  ): Promise<{ property: string; rows: Array<Record<string, unknown>>; source: Record<string, unknown> }> {
    this.authz.requirePermission(principal, "seo.search_console.read");
    const target = await this.resolveScTarget(principal, selector);
    const body = buildSearchAnalyticsBody({ ...input, dimensions: ["page"] });
    const data = await this.requireSc().searchAnalytics(target.accessToken, target.property.siteUrl, body);
    const { rows } = parseSearchAnalytics(data);
    return {
      property: target.property.siteUrl,
      rows: rows.map((r) => this.rowToObject(r, ["page"])),
      source: { type: SourceType.GOOGLE_SEARCH_CONSOLE, observedAt: new Date().toISOString() },
    };
  }

  async scPerformance(
    principal: Principal,
    selector: { connectionId?: string; propertyUrl?: string },
    input: SearchAnalyticsInput,
  ): Promise<{ property: string; totals: Record<string, number>; rows: Array<Record<string, unknown>>; source: Record<string, unknown> }> {
    this.authz.requirePermission(principal, "seo.search_console.read");
    const target = await this.resolveScTarget(principal, selector);
    const body = buildSearchAnalyticsBody(input);
    const data = await this.requireSc().searchAnalytics(target.accessToken, target.property.siteUrl, body);
    const { rows } = parseSearchAnalytics(data);
    const totals = rows.reduce(
      (acc, r) => ({ clicks: acc.clicks + r.clicks, impressions: acc.impressions + r.impressions }),
      { clicks: 0, impressions: 0 },
    );
    const dims = input.dimensions ?? [];
    return {
      property: target.property.siteUrl,
      totals,
      rows: rows.map((r) => this.rowToObject(r, dims)),
      source: { type: SourceType.GOOGLE_SEARCH_CONSOLE, observedAt: new Date().toISOString() },
    };
  }

  // ── internals ───────────────────────────────────────────────────────────────

  private rowToObject(r: ScRow, dimensions: readonly string[]): Record<string, unknown> {
    const obj: Record<string, unknown> = {
      clicks: r.clicks,
      impressions: r.impressions,
      ctr: r.ctr,
      position: r.position,
    };
    dimensions.forEach((d, i) => {
      obj[d] = r.keys[i] ?? null;
    });
    return obj;
  }

  private async collectPage(
    principal: Principal,
    websiteId: string,
    url: string | undefined,
    permission: Parameters<AuthorizationService["requirePermission"]>[1],
  ): Promise<SEOPage> {
    this.authz.requirePermission(principal, permission);
    const { ref, site } = await this.resolveWebsite(principal, websiteId);
    return this.safeCollect(
      () => this.deps.website.analyzePage({ organizationId: ref.organizationId, site }, url ?? site.toString()),
      site.hostname,
    );
  }

  private async safeCollect<T>(fn: () => Promise<T>, hostname: string): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw this.mapTargetError(e, hostname);
    }
  }

  private mapTargetError(e: unknown, hostname: string): unknown {
    if (
      e &&
      typeof e === "object" &&
      "code" in e &&
      (e as { code?: string }).code === "VALIDATION" &&
      (e as { details?: { reason?: string } }).details?.reason === "target_not_allowed"
    ) {
      return SeoErrors.targetNotAllowed(String((e as { details?: { url?: string } }).details?.url ?? ""), hostname);
    }
    return e;
  }

  private assertWithinSite(target: string, site: URL): URL {
    const u = normalizeUrl(target);
    const base = site.hostname.replace(/^www\./, "");
    const host = u.hostname.toLowerCase();
    if (host !== base && host !== `www.${base}` && !host.endsWith(`.${base}`)) {
      throw SeoErrors.targetNotAllowed(u.toString(), base);
    }
    return u;
  }

  private async searchConsoleAvailable(principal: Principal): Promise<boolean> {
    if (!this.deps.connections) return false;
    const conns = await this.deps.connections.listAccounts(principal.organizationId, this.scProviderId);
    return conns.some((c) => c.status === ConnectionStatus.CONNECTED);
  }

  private requireConnections(): ConnectionManager {
    if (!this.deps.connections) throw SeoErrors.providerNotConfigured(this.scProviderId);
    return this.deps.connections;
  }

  private requireSc(): SearchConsoleClient {
    if (!this.deps.searchConsole) throw SeoErrors.providerNotConfigured(this.scProviderId);
    return this.deps.searchConsole;
  }

  private async requireScConnection(principal: Principal, connectionId: string): Promise<Connection> {
    const connection = await this.requireConnections().getConnection(connectionId, principal.organizationId);
    if (!connection || connection.providerId !== this.scProviderId) {
      throw Errors.notFound(`Search Console connection '${connectionId}' not found`);
    }
    if (connection.status !== ConnectionStatus.CONNECTED) {
      if (
        connection.status === ConnectionStatus.REVOKED ||
        connection.status === ConnectionStatus.EXPIRED ||
        connection.status === ConnectionStatus.REAUTH_REQUIRED
      ) {
        throw Errors.connectionRevoked(`Search Console connection is ${connection.status}`);
      }
      throw Errors.connectionRequired(this.scProviderId, `Search Console connection is ${connection.status}`);
    }
    return connection;
  }

  private async resolveScConnectionId(principal: Principal, connectionId?: string): Promise<Connection> {
    if (connectionId) return this.requireScConnection(principal, connectionId);
    const conns = (await this.requireConnections().listAccounts(principal.organizationId, this.scProviderId)).filter(
      (c) => c.status === ConnectionStatus.CONNECTED,
    );
    if (conns.length === 0) throw Errors.connectionRequired(this.scProviderId, "No connected Search Console account");
    if (conns.length > 1) {
      throw Errors.requiresInput("Multiple Search Console connections exist; specify connectionId", {
        connectionIds: conns.map((c) => c.id),
      });
    }
    return conns[0]!;
  }

  private assertScScope(connection: Connection): void {
    if (!connection.scopes.includes(SEARCH_CONSOLE_OAUTH_SCOPE)) {
      throw Errors.scopeRequired([SEARCH_CONSOLE_OAUTH_SCOPE]);
    }
  }
}
