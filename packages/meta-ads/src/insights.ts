import { z } from "zod";
import { Errors } from "@super-mcp/core";
import type { MetaInsightRow } from "./types.js";

/**
 * Controlled insights query model (§15–§17, §47).
 *
 * The AI NEVER supplies raw Graph API parameters. It chooses from an allowlisted
 * set of levels, metrics, breakdowns, date ranges, filters, and a bounded limit;
 * this module compiles those into safe Graph `insights` params. There is no
 * arbitrary query / endpoint-path surface. Requested date ranges are NEVER
 * silently altered (§17).
 */

export const INSIGHT_LEVELS = ["account", "campaign", "adset", "ad"] as const;
export type InsightLevel = (typeof INSIGHT_LEVELS)[number];

export const DATE_PRESETS = [
  "TODAY",
  "YESTERDAY",
  "LAST_7_DAYS",
  "LAST_30_DAYS",
  "THIS_MONTH",
  "LAST_MONTH",
  "MAXIMUM",
  "CUSTOM",
] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

const PRESET_MAP: Record<Exclude<DatePreset, "CUSTOM">, string> = {
  TODAY: "today",
  YESTERDAY: "yesterday",
  LAST_7_DAYS: "last_7d",
  LAST_30_DAYS: "last_30d",
  THIS_MONTH: "this_month",
  LAST_MONTH: "last_month",
  MAXIMUM: "maximum",
};

/** Friendly metric → Graph `insights` field. Allowlist only. */
const METRIC_MAP: Record<string, string> = {
  spend: "spend",
  impressions: "impressions",
  reach: "reach",
  clicks: "clicks",
  ctr: "ctr",
  cpc: "cpc",
  cpm: "cpm",
  frequency: "frequency",
  actions: "actions",
  conversions: "conversions",
  cost_per_action: "cost_per_action_type",
  action_values: "action_values",
  purchase_roas: "purchase_roas",
};
export const KNOWN_METRICS = Object.keys(METRIC_MAP);

/** Numeric metric fields (for normalization). `actions`/`action_values` stay structured. */
const NUMERIC_METRICS = new Set([
  "spend", "impressions", "reach", "clicks", "ctr", "cpc", "cpm", "frequency", "conversions",
]);

/** Allowlisted breakdowns (§15). */
export const BREAKDOWNS = [
  "age",
  "gender",
  "country",
  "region",
  "publisher_platform",
  "platform_position",
  "device_platform",
  "impression_device",
] as const;
export type Breakdown = (typeof BREAKDOWNS)[number];

/** Allowlisted filter fields + operators (§15 — not arbitrary filtering). */
const FILTER_FIELDS = ["campaign.id", "adset.id", "ad.id"] as const;
const FILTER_OPERATORS = ["EQUAL", "IN", "CONTAIN"] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;
const MAX_RANGE_DAYS = 455; // Meta caps insights windows at ~37 months, but we are stricter.
const MAX_LIMIT = 1000;
const DEFAULT_LIMIT = 100;

export const InsightsQuerySchema = z
  .object({
    level: z.enum(INSIGHT_LEVELS),
    metrics: z.array(z.string().min(1)).min(1).max(20),
    datePreset: z.enum(DATE_PRESETS).default("LAST_30_DAYS"),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    breakdowns: z.array(z.enum(BREAKDOWNS)).max(4).optional(),
    filters: z
      .array(
        z.object({
          field: z.enum(FILTER_FIELDS),
          operator: z.enum(FILTER_OPERATORS),
          value: z.union([z.string(), z.array(z.string())]),
        }),
      )
      .max(5)
      .optional(),
    limit: z.number().int().positive().max(MAX_LIMIT).optional(),
  })
  .strict();

export type InsightsQueryInput = z.infer<typeof InsightsQuerySchema>;

function mapMetric(friendly: string): string {
  const field = METRIC_MAP[friendly];
  if (!field) {
    throw Errors.validation(`Metric '${friendly}' is not available`, { allowed: KNOWN_METRICS });
  }
  return field;
}

function validateCustomRange(startDate?: string, endDate?: string): { since: string; until: string } {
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
  if (start > end) throw Errors.validation("startDate must be on or before endDate");
  const days = (end - start) / (1000 * 60 * 60 * 24);
  if (days > MAX_RANGE_DAYS) throw Errors.validation(`Date range too large (max ${MAX_RANGE_DAYS} days)`);
  return { since: startDate, until: endDate };
}

/** Compile a validated query into safe Graph `insights` parameters. */
export function buildInsightsParams(input: InsightsQueryInput): {
  params: Record<string, string>;
  context: { since?: string; until?: string; datePreset?: string };
} {
  const parsed = InsightsQuerySchema.parse(input);
  const fields = [...new Set(parsed.metrics.map(mapMetric))];

  const params: Record<string, string> = {
    level: parsed.level,
    fields: fields.join(","),
    limit: String(parsed.limit ?? DEFAULT_LIMIT),
  };

  const context: { since?: string; until?: string; datePreset?: string } = {};
  if (parsed.datePreset === "CUSTOM") {
    const { since, until } = validateCustomRange(parsed.startDate, parsed.endDate);
    params.time_range = JSON.stringify({ since, until });
    context.since = since;
    context.until = until;
  } else {
    params.date_preset = PRESET_MAP[parsed.datePreset];
    context.datePreset = params.date_preset;
  }

  if (parsed.breakdowns && parsed.breakdowns.length > 0) {
    params.breakdowns = parsed.breakdowns.join(",");
  }
  if (parsed.filters && parsed.filters.length > 0) {
    params.filtering = JSON.stringify(
      parsed.filters.map((f) => ({
        field: f.field,
        operator: f.operator,
        value: f.value,
      })),
    );
  }

  return { params, context };
}

/** Normalize Graph insight rows: numeric metrics → numbers; structured kept as-is. */
export function parseInsights(data: unknown): MetaInsightRow[] {
  const envelope = Array.isArray(data) ? data : (data as { data?: unknown[] })?.data;
  if (!Array.isArray(envelope)) return [];
  const rows: MetaInsightRow[] = [];
  for (const raw of envelope) {
    if (typeof raw !== "object" || raw === null) continue;
    const row: Record<string, string | number | undefined> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (NUMERIC_METRICS.has(k) && (typeof v === "string" || typeof v === "number")) {
        const n = Number(v);
        row[k] = Number.isFinite(n) ? n : undefined;
      } else if (typeof v === "string" || typeof v === "number") {
        row[k] = v;
      } else if (v !== null && v !== undefined) {
        // Structured metrics (actions, action_values) → compact JSON string so the
        // ambiguous shape is preserved, not silently flattened (§16).
        row[k] = JSON.stringify(v);
      }
    }
    rows.push(row);
  }
  return rows;
}
