import { z } from "zod";
import { Errors } from "@super-mcp/core";

/**
 * Controlled reporting query model (§16–§17).
 *
 * The AI NEVER supplies raw GAQL. It chooses from an allowlisted set of
 * resources, fields, date ranges, and ordering; this module compiles those
 * choices into a safe GAQL string. Every token is mapped from the allowlist to a
 * fixed GAQL fragment, so there is no query-injection surface.
 */

export const REPORT_RESOURCES = ["campaign", "ad_group", "keyword_view"] as const;
export type ReportResource = (typeof REPORT_RESOURCES)[number];

export const DATE_RANGE_PRESETS = [
  "TODAY",
  "YESTERDAY",
  "LAST_7_DAYS",
  "LAST_30_DAYS",
  "THIS_MONTH",
  "LAST_MONTH",
  "CUSTOM",
] as const;
export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];

/** Friendly field name → GAQL field, per resource. Allowlist only. */
const COMMON_METRICS: Record<string, string> = {
  impressions: "metrics.impressions",
  clicks: "metrics.clicks",
  cost: "metrics.cost_micros",
  conversions: "metrics.conversions",
  conversions_value: "metrics.conversions_value",
  ctr: "metrics.ctr",
  average_cpc: "metrics.average_cpc",
  date: "segments.date",
};

const FIELD_MAP: Record<ReportResource, Record<string, string>> = {
  campaign: {
    campaign_id: "campaign.id",
    campaign_name: "campaign.name",
    campaign_status: "campaign.status",
    ...COMMON_METRICS,
  },
  ad_group: {
    ad_group_id: "ad_group.id",
    ad_group_name: "ad_group.name",
    ad_group_status: "ad_group.status",
    campaign_name: "campaign.name",
    ...COMMON_METRICS,
  },
  keyword_view: {
    keyword_text: "ad_group_criterion.keyword.text",
    match_type: "ad_group_criterion.keyword.match_type",
    ad_group_name: "ad_group.name",
    campaign_name: "campaign.name",
    ...COMMON_METRICS,
  },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CUSTOM_RANGE_DAYS = 366;
const MAX_LIMIT = 10_000;
const DEFAULT_LIMIT = 1_000;

export const ReportQuerySchema = z
  .object({
    resource: z.enum(REPORT_RESOURCES),
    fields: z.array(z.string().min(1)).min(1).max(20),
    dateRange: z.enum(DATE_RANGE_PRESETS).default("LAST_30_DAYS"),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    orderBy: z
      .object({
        field: z.string().min(1),
        direction: z.enum(["ASC", "DESC"]).default("DESC"),
      })
      .optional(),
    limit: z.number().int().positive().max(MAX_LIMIT).optional(),
  })
  .strict();

export type ReportQueryInput = z.infer<typeof ReportQuerySchema>;

function mapField(resource: ReportResource, friendly: string): string {
  const gaql = FIELD_MAP[resource][friendly];
  if (!gaql) {
    throw Errors.validation(
      `Field '${friendly}' is not available on resource '${resource}'`,
      { allowed: Object.keys(FIELD_MAP[resource]) },
    );
  }
  return gaql;
}

function validateCustomRange(startDate?: string, endDate?: string): { start: string; end: string } {
  if (!startDate || !endDate) {
    throw Errors.validation("CUSTOM date range requires startDate and endDate (YYYY-MM-DD)");
  }
  if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
    throw Errors.validation("startDate/endDate must be YYYY-MM-DD");
  }
  const start = Date.parse(startDate);
  const end = Date.parse(endDate);
  if (Number.isNaN(start) || Number.isNaN(end)) {
    throw Errors.validation("startDate/endDate are not valid dates");
  }
  if (start > end) {
    throw Errors.validation("startDate must be on or before endDate");
  }
  const days = (end - start) / (1000 * 60 * 60 * 24);
  if (days > MAX_CUSTOM_RANGE_DAYS) {
    throw Errors.validation(`Date range too large (max ${MAX_CUSTOM_RANGE_DAYS} days)`);
  }
  return { start: startDate, end: endDate };
}

/** Compile a validated report query into a safe GAQL string. */
export function buildReportQuery(input: ReportQueryInput): { gaql: string; fieldMask: string[] } {
  const parsed = ReportQuerySchema.parse(input);
  const resource = parsed.resource;

  const selectFields = parsed.fields.map((f) => mapField(resource, f));
  // De-duplicate while preserving order.
  const uniqueFields = [...new Set(selectFields)];

  let dateCondition: string;
  if (parsed.dateRange === "CUSTOM") {
    const { start, end } = validateCustomRange(parsed.startDate, parsed.endDate);
    dateCondition = `segments.date BETWEEN '${start}' AND '${end}'`;
  } else {
    dateCondition = `segments.date DURING ${parsed.dateRange}`;
  }

  let query = `SELECT ${uniqueFields.join(", ")} FROM ${resource} WHERE ${dateCondition}`;

  if (parsed.orderBy) {
    const orderField = mapField(resource, parsed.orderBy.field);
    query += ` ORDER BY ${orderField} ${parsed.orderBy.direction}`;
  }
  query += ` LIMIT ${parsed.limit ?? DEFAULT_LIMIT}`;

  return { gaql: query, fieldMask: parsed.fields };
}

const ReportResponseSchema = z.object({
  results: z.array(z.record(z.unknown())).optional(),
  nextPageToken: z.string().optional(),
  totalResultsCount: z.union([z.string(), z.number()]).optional(),
});

/** Normalize a search response into stable report rows. */
export function parseReportResults(data: unknown): {
  rows: Array<Record<string, unknown>>;
  nextPageToken?: string;
  totalResults?: number;
} {
  const parsed = ReportResponseSchema.safeParse(data);
  if (!parsed.success) return { rows: [] };
  const total =
    parsed.data.totalResultsCount !== undefined
      ? Number(parsed.data.totalResultsCount)
      : undefined;
  return {
    rows: parsed.data.results ?? [],
    ...(parsed.data.nextPageToken ? { nextPageToken: parsed.data.nextPageToken } : {}),
    ...(total !== undefined && Number.isFinite(total) ? { totalResults: total } : {}),
  };
}

/** List the allowlisted fields for a resource (surfaced to the AI as options). */
export function availableFields(resource: ReportResource): string[] {
  return Object.keys(FIELD_MAP[resource]);
}
