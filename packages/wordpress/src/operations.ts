import { z } from "zod";

/**
 * Connector wire contract (§8 "connector trust boundary").
 *
 * The connector exposes a FIXED, ALLOWLISTED set of operations. There is no
 * generic "run PHP", "run SQL", "write file", or "fetch URL" operation. Every op
 * below maps to a specific, bounded capability the connector implements natively.
 * The Super MCP intelligence lives here (server-side), never in the connector.
 */

/** Connector HTTP path that receives signed op-dispatch requests. */
export const CONNECTOR_EXECUTE_PATH = "/wp-json/super-mcp/v1/execute";

/** Allowlisted read operations (never mutate state). */
export const READ_OPERATIONS = ["site.info", "health.check"] as const;

/** Allowlisted repair actions (state-changing, each independently verifiable). */
export const REPAIR_ACTIONS = ["flush_cache", "flush_rewrite_rules", "deactivate_plugin"] as const;
export type RepairAction = (typeof REPAIR_ACTIONS)[number];

export function isRepairAction(value: unknown): value is RepairAction {
  return typeof value === "string" && (REPAIR_ACTIONS as readonly string[]).includes(value);
}

/** Per-action parameter schemas. Unknown keys are stripped (no smuggling). */
export const REPAIR_ACTION_PARAMS: Record<RepairAction, z.ZodObject<z.ZodRawShape>> = {
  flush_cache: z.object({}).strict(),
  flush_rewrite_rules: z.object({}).strict(),
  deactivate_plugin: z.object({ plugin: z.string().min(1).max(255) }).strict(),
};

/** Human + machine description of each repair action, surfaced in plans. */
export const REPAIR_ACTION_META: Record<
  RepairAction,
  { title: string; reversible: boolean; risk: "LOW" | "MEDIUM" | "HIGH" }
> = {
  flush_cache: { title: "Flush object/page cache", reversible: true, risk: "LOW" },
  flush_rewrite_rules: { title: "Flush rewrite rules (fix permalinks)", reversible: true, risk: "LOW" },
  deactivate_plugin: { title: "Deactivate a faulty plugin", reversible: true, risk: "MEDIUM" },
};

// ── Connector response envelopes ──────────────────────────────────────────────

export const ConnectorSiteInfoSchema = z.object({
  siteUrl: z.string().url(),
  wpVersion: z.string(),
  phpVersion: z.string(),
  connectorVersion: z.string(),
  siteIdentity: z.string(), // stable per-site identifier (e.g. hashed home URL + salt)
  isMultisite: z.boolean().optional(),
  activeTheme: z.string().optional(),
  activePlugins: z.array(z.string()).optional(),
  /** Capabilities the connector advertises (negotiated, not assumed). */
  capabilities: z.array(z.string()).optional(),
});
export type ConnectorSiteInfo = z.infer<typeof ConnectorSiteInfoSchema>;

export const HealthCheckSchema = z.object({
  id: z.string(),
  status: z.enum(["PASS", "WARN", "FAIL"]),
  label: z.string(),
  value: z.unknown().optional(),
  evidence: z.record(z.unknown()).optional(),
});
export type HealthCheck = z.infer<typeof HealthCheckSchema>;

export const ConnectorHealthSchema = z.object({
  checks: z.array(HealthCheckSchema),
  generatedAt: z.string(),
});
export type ConnectorHealth = z.infer<typeof ConnectorHealthSchema>;

export const ConnectorRepairResultSchema = z.object({
  action: z.string(),
  applied: z.boolean(),
  before: z.record(z.unknown()).optional(),
  after: z.record(z.unknown()).optional(),
  message: z.string().optional(),
});
export type ConnectorRepairResult = z.infer<typeof ConnectorRepairResultSchema>;
