import { z } from "zod";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ToolDefinition,
  type ToolInput,
} from "@super-mcp/registry";
import { PAGESPEED_PROVIDER_ID, SEARCH_CONSOLE_OAUTH_SCOPE, SEARCH_CONSOLE_PROVIDER_ID, SEO_WEBSITE_PROVIDER_ID } from "./scopes.js";
import { PAGESPEED_STRATEGIES, type PageSpeedStrategy } from "./pagespeed.js";
import type { SeoService } from "./service.js";

/**
 * The SEO tool catalog (§11, §36, §59). Every tool is code-backed, granular, and
 * registered into the SHARED ToolRegistry so it runs through the ONE ToolExecutor.
 * There is NO `seo.do_everything` tool and NO generic `seo.fetch(url)`.
 *
 * Phase 10 is read/analysis/planning only: there are NO mutation tools, so no tool
 * sets `requiresApproval`/`supportsVerification` (those are reserved for future,
 * approval-gated, independently-verified SEO mutations — §32, §33, §52).
 */
export function createSeoTools(service: SeoService): ToolDefinition[] {
  const read = {
    category: ToolCategory.SEO,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    timeoutMs: 30_000,
    riskLevel: ToolRiskLevel.READ,
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
  } as const;

  const websiteInput = { websiteId: z.string().min(1), url: z.string().url().optional() };
  const scSelector = { connectionId: z.string().min(1).optional(), propertyUrl: z.string().min(1).optional() };
  const scDateInput = {
    ...scSelector,
    startDate: z.string(),
    endDate: z.string(),
    rowLimit: z.number().int().positive().max(25_000).optional(),
    startRow: z.number().int().nonnegative().optional(),
  };

  const url = (i: ToolInput): string | undefined => (typeof i.url === "string" ? i.url : undefined);

  const websiteAudit: ToolDefinition = {
    ...read,
    id: "seo.website.audit",
    name: "Audit website SEO",
    description: "Collect public SEO evidence (HTML/robots/sitemap), analyze it, and return findings + score. Read-only.",
    category: ToolCategory.SEO,
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.audit.read"],
    handler: (i, ctx) => service.auditWebsite(ctx.principal, String(i.websiteId), url(i)),
  };

  const websiteHealth: ToolDefinition = {
    ...read,
    id: "seo.website.health",
    name: "Website SEO health",
    description: "Structured health signals for a website. Unavailable checks return UNKNOWN, never a fake PASS.",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.website.read"],
    handler: (i, ctx) => service.websiteHealth(ctx.principal, String(i.websiteId), url(i)),
  };

  const pageAnalyze: ToolDefinition = {
    ...read,
    id: "seo.page.analyze",
    name: "Analyze a page",
    description: "Analyze a single page. The URL must belong to the selected website (domain-bound; no arbitrary scanning).",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.page.read"],
    handler: (i, ctx) => service.analyzePage(ctx.principal, String(i.websiteId), url(i)),
  };

  const technicalCheck: ToolDefinition = {
    ...read,
    id: "seo.technical.check",
    name: "Technical SEO check",
    description: "Technical signals: status, HTTPS, canonical, robots meta, X-Robots-Tag, indexability.",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.technical.read"],
    handler: (i, ctx) => service.technicalCheck(ctx.principal, String(i.websiteId), url(i)),
  };

  const metaCheck: ToolDefinition = {
    ...read,
    id: "seo.meta.check",
    name: "Meta check",
    description: "Title/description/canonical/robots + OpenGraph/Twitter metadata, with evidence-based findings.",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.meta.read"],
    handler: (i, ctx) => service.metaCheck(ctx.principal, String(i.websiteId), url(i)),
  };

  const indexationCheck: ToolDefinition = {
    ...read,
    id: "seo.indexation.check",
    name: "Indexation check",
    description: "Separates TECHNICAL indexability from OBSERVED Google indexation (never inferred from HTML alone).",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.indexation.read"],
    handler: (i, ctx) => service.indexationCheck(ctx.principal, String(i.websiteId), url(i)),
  };

  const sitemapCheck: ToolDefinition = {
    ...read,
    id: "seo.sitemap.check",
    name: "Sitemap check",
    description: "Fetch + validate a sitemap (bounded). Checks existence, status, XML validity, URL count.",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object({ websiteId: z.string().min(1), sitemapUrl: z.string().url().optional() }),
    permissions: ["seo.sitemap.read"],
    handler: (i, ctx) =>
      service.sitemapCheck(ctx.principal, String(i.websiteId), typeof i.sitemapUrl === "string" ? i.sitemapUrl : undefined),
  };

  const robotsCheck: ToolDefinition = {
    ...read,
    id: "seo.robots.check",
    name: "Robots check",
    description: "Fetch + parse robots.txt: groups, allow/disallow, sitemap references.",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object({ websiteId: z.string().min(1) }),
    permissions: ["seo.robots.read"],
    handler: (i, ctx) => service.robotsCheck(ctx.principal, String(i.websiteId)),
  };

  const structuredDataCheck: ToolDefinition = {
    ...read,
    id: "seo.structured-data.check",
    name: "Structured data check",
    description: "Detect + validate JSON-LD. Reports VALID_SCHEMA separately from SEARCH_ENGINE_ELIGIBILITY.",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.structured_data.read"],
    handler: (i, ctx) => service.structuredDataCheck(ctx.principal, String(i.websiteId), url(i)),
  };

  const internalLinksCheck: ToolDefinition = {
    ...read,
    id: "seo.internal-links.check",
    name: "Internal links check",
    description: "Internal/external link signals for a page (single-page heuristic; bounded).",
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.internal_links.read"],
    handler: (i, ctx) => service.internalLinksCheck(ctx.principal, String(i.websiteId), url(i)),
  };

  const performanceCheck: ToolDefinition = {
    ...read,
    id: "seo.performance.check",
    name: "Performance check",
    description: "Real PageSpeed/Lighthouse metrics (requires PageSpeed provider). Not Google Search rankings.",
    providerId: PAGESPEED_PROVIDER_ID,
    inputSchema: z.object({ ...websiteInput, strategy: z.enum(PAGESPEED_STRATEGIES).optional() }),
    permissions: ["seo.performance.read"],
    handler: (i, ctx) =>
      service.performanceCheck(
        ctx.principal,
        String(i.websiteId),
        url(i),
        (typeof i.strategy === "string" ? i.strategy : "MOBILE") as PageSpeedStrategy,
      ),
  };

  const scQueries: ToolDefinition = {
    ...read,
    id: "seo.search-console.queries",
    name: "Search Console queries",
    description: "Top search queries (clicks/impressions/CTR/position) for the resolved Search Console property.",
    providerId: SEARCH_CONSOLE_PROVIDER_ID,
    requiresConnection: SEARCH_CONSOLE_PROVIDER_ID,
    scopes: [SEARCH_CONSOLE_OAUTH_SCOPE],
    inputSchema: z.object(scDateInput),
    permissions: ["seo.search_console.read"],
    handler: (i, ctx) => service.scQueries(ctx.principal, scSelectorFrom(i), scInputFrom(i)),
  };

  const scPages: ToolDefinition = {
    ...read,
    id: "seo.search-console.pages",
    name: "Search Console pages",
    description: "Top pages (clicks/impressions/CTR/position) for the resolved Search Console property.",
    providerId: SEARCH_CONSOLE_PROVIDER_ID,
    requiresConnection: SEARCH_CONSOLE_PROVIDER_ID,
    scopes: [SEARCH_CONSOLE_OAUTH_SCOPE],
    inputSchema: z.object(scDateInput),
    permissions: ["seo.search_console.read"],
    handler: (i, ctx) => service.scPages(ctx.principal, scSelectorFrom(i), scInputFrom(i)),
  };

  const scPerformance: ToolDefinition = {
    ...read,
    id: "seo.search-console.performance",
    name: "Search Console performance",
    description: "Aggregate Search Console performance over a validated date range + optional dimensions.",
    providerId: SEARCH_CONSOLE_PROVIDER_ID,
    requiresConnection: SEARCH_CONSOLE_PROVIDER_ID,
    scopes: [SEARCH_CONSOLE_OAUTH_SCOPE],
    inputSchema: z.object({
      ...scDateInput,
      dimensions: z.array(z.enum(["query", "page", "country", "device", "date", "searchAppearance"])).max(4).optional(),
    }),
    permissions: ["seo.search_console.read"],
    handler: (i, ctx) =>
      service.scPerformance(ctx.principal, scSelectorFrom(i), {
        ...scInputFrom(i),
        ...(Array.isArray(i.dimensions) ? { dimensions: i.dimensions as string[] as never } : {}),
      }),
  };

  const actionPlan: ToolDefinition = {
    ...read,
    id: "seo.action.plan",
    name: "Plan SEO actions",
    description: "Turn findings into a read-only action plan with risks, approval needs, and verification methods. No changes made.",
    riskLevel: ToolRiskLevel.LOW,
    providerId: SEO_WEBSITE_PROVIDER_ID,
    inputSchema: z.object(websiteInput),
    permissions: ["seo.action.plan"],
    handler: (i, ctx) => service.actionPlan(ctx.principal, String(i.websiteId), url(i)),
  };

  return [
    websiteAudit,
    websiteHealth,
    pageAnalyze,
    technicalCheck,
    metaCheck,
    indexationCheck,
    sitemapCheck,
    robotsCheck,
    structuredDataCheck,
    internalLinksCheck,
    performanceCheck,
    scQueries,
    scPages,
    scPerformance,
    actionPlan,
  ];
}

function scSelectorFrom(i: ToolInput): { connectionId?: string; propertyUrl?: string } {
  return {
    ...(typeof i.connectionId === "string" ? { connectionId: i.connectionId } : {}),
    ...(typeof i.propertyUrl === "string" ? { propertyUrl: i.propertyUrl } : {}),
  };
}

function scInputFrom(i: ToolInput): { startDate: string; endDate: string; rowLimit?: number; startRow?: number } {
  return {
    startDate: String(i.startDate),
    endDate: String(i.endDate),
    ...(typeof i.rowLimit === "number" ? { rowLimit: i.rowLimit } : {}),
    ...(typeof i.startRow === "number" ? { startRow: i.startRow } : {}),
  };
}
