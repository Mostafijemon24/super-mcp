import type { ConnectorHealth, HealthCheck, RepairAction } from "./operations.js";
import { REPAIR_ACTION_META } from "./operations.js";

/**
 * Evidence-based diagnosis (§8). Findings are DERIVED from concrete connector
 * evidence (health checks), never invented. Each finding records the exact check
 * that produced it so that a later repair can be INDEPENDENTLY verified by
 * re-reading that same check from the live site.
 */

export type Severity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface Finding {
  readonly id: string;
  readonly checkId: string;
  readonly severity: Severity;
  readonly title: string;
  readonly status: "WARN" | "FAIL";
  readonly evidence: Record<string, unknown>;
  /** The automatable repair action, if one exists; otherwise this is manual. */
  readonly recommendedAction?: RepairAction;
  readonly actionParams?: Record<string, unknown>;
  readonly manualGuidance?: string;
}

interface DiagnosisRule {
  readonly findingId: string;
  readonly title: string;
  readonly severity: Severity;
  readonly action?: RepairAction;
  readonly paramsFromEvidence?: (evidence: Record<string, unknown>) => Record<string, unknown> | undefined;
  readonly manualGuidance?: string;
}

/** checkId → how to turn a failing check into a finding. */
const RULES: Record<string, DiagnosisRule> = {
  permalinks: {
    findingId: "permalinks_broken",
    title: "Permalinks / rewrite rules are broken",
    severity: "HIGH",
    action: "flush_rewrite_rules",
  },
  object_cache: {
    findingId: "object_cache_stale",
    title: "Object cache is stale or misconfigured",
    severity: "MEDIUM",
    action: "flush_cache",
  },
  plugin_fatal: {
    findingId: "plugin_fatal",
    title: "A plugin is causing a fatal error",
    severity: "CRITICAL",
    action: "deactivate_plugin",
    paramsFromEvidence: (ev) => (typeof ev.plugin === "string" ? { plugin: ev.plugin } : undefined),
  },
  php_version: {
    findingId: "php_outdated",
    title: "PHP version is outdated",
    severity: "MEDIUM",
    manualGuidance: "Upgrade PHP through your hosting provider; this cannot be done safely from the connector.",
  },
  wp_version: {
    findingId: "wp_outdated",
    title: "WordPress core is outdated",
    severity: "MEDIUM",
    manualGuidance: "Update WordPress core via a reviewed, backed-up maintenance window.",
  },
  https: {
    findingId: "no_https",
    title: "Site is not served over HTTPS",
    severity: "HIGH",
    manualGuidance: "Install a TLS certificate and correct the site/home URL.",
  },
  db_connectivity: {
    findingId: "db_error",
    title: "Database connectivity problem",
    severity: "CRITICAL",
    manualGuidance: "Verify database credentials/host; connector cannot alter DB access.",
  },
};

export function deriveFindings(health: ConnectorHealth): Finding[] {
  const findings: Finding[] = [];
  for (const check of health.checks) {
    if (check.status === "PASS") continue;
    const rule = RULES[check.id];
    if (!rule) continue;
    const evidence: Record<string, unknown> = {
      checkId: check.id,
      status: check.status,
      label: check.label,
      ...(check.value !== undefined ? { value: check.value } : {}),
      ...(check.evidence ?? {}),
    };
    const actionParams = rule.action && rule.paramsFromEvidence ? rule.paramsFromEvidence(evidence) : undefined;
    // An action that needs params but cannot derive them is downgraded to manual.
    const automatable = rule.action !== undefined && (!rule.paramsFromEvidence || actionParams !== undefined);

    findings.push({
      id: rule.findingId,
      checkId: check.id,
      severity: rule.severity,
      title: rule.title,
      status: check.status,
      evidence,
      ...(automatable && rule.action ? { recommendedAction: rule.action } : {}),
      ...(automatable && actionParams ? { actionParams } : {}),
      ...(!automatable
        ? { manualGuidance: rule.manualGuidance ?? "Manual intervention required; no safe automated fix." }
        : {}),
    });
  }
  return findings;
}

export interface RepairStep {
  readonly stepId: string;
  readonly findingId: string;
  readonly checkId: string;
  readonly action: RepairAction;
  readonly params: Record<string, unknown>;
  readonly title: string;
  readonly risk: "LOW" | "MEDIUM" | "HIGH";
  readonly reversible: boolean;
  readonly requiresApproval: boolean;
}

export interface ManualItem {
  readonly findingId: string;
  readonly title: string;
  readonly severity: Severity;
  readonly guidance: string;
}

export interface RepairPlan {
  readonly steps: RepairStep[];
  readonly manual: ManualItem[];
}

export function buildRepairPlan(findings: readonly Finding[]): RepairPlan {
  const steps: RepairStep[] = [];
  const manual: ManualItem[] = [];
  let i = 0;
  for (const f of findings) {
    if (f.recommendedAction) {
      const meta = REPAIR_ACTION_META[f.recommendedAction];
      steps.push({
        stepId: `step-${++i}`,
        findingId: f.id,
        checkId: f.checkId,
        action: f.recommendedAction,
        params: f.actionParams ?? {},
        title: meta.title,
        risk: meta.risk,
        reversible: meta.reversible,
        // All automated mutations are approval-gated regardless of per-action risk.
        requiresApproval: true,
      });
    } else {
      manual.push({
        findingId: f.id,
        title: f.title,
        severity: f.severity,
        guidance: f.manualGuidance ?? "Manual intervention required.",
      });
    }
  }
  return { steps, manual };
}

/**
 * Independent verification primitive: given a FRESH health report (re-read from
 * the live site AFTER a repair), decide whether the targeted check now passes.
 * This never consults the repair's own response — only live state.
 */
export function isCheckResolved(checkId: string, freshHealth: ConnectorHealth): boolean {
  const check: HealthCheck | undefined = freshHealth.checks.find((c) => c.id === checkId);
  if (!check) return false; // if the check vanished we cannot assert success
  return check.status === "PASS";
}

export function summarizeHealth(health: ConnectorHealth): {
  total: number;
  pass: number;
  warn: number;
  fail: number;
  overall: "HEALTHY" | "DEGRADED" | "UNHEALTHY";
} {
  let pass = 0;
  let warn = 0;
  let fail = 0;
  for (const c of health.checks) {
    if (c.status === "PASS") pass++;
    else if (c.status === "WARN") warn++;
    else fail++;
  }
  const overall = fail > 0 ? "UNHEALTHY" : warn > 0 ? "DEGRADED" : "HEALTHY";
  return { total: health.checks.length, pass, warn, fail, overall };
}
