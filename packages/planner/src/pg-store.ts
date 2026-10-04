import type { Database, Querier } from "@super-mcp/database";
import { Errors } from "@super-mcp/core";
import type { PlannerStore } from "./store.js";
import type { CapabilitySource, ExecutionRow, PlanState, PlanStep, StepState, StoredPlan } from "./types.js";

export class PgPlannerStore implements PlannerStore {
  constructor(private readonly db: Database) {}

  async insert(plan: StoredPlan): Promise<void> {
    await this.tx(plan.organizationId, async (q) => {
      await q.query(
        `INSERT INTO agent_plans (
          id, organization_id, actor_id, parent_plan_id, plan_version, intent_hash, intent_summary, plan_hash,
          state, risk, estimated_cost, actual_cost, policy_version, expires_at, created_at, updated_at,
          explanation, lineage_hashes, replan_count, tool_calls, objective_kind, constraints
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb)`,
        planParams(plan),
      );
      for (const step of plan.steps) await insertStep(q, plan, step);
    });
  }

  async update(plan: StoredPlan): Promise<void> {
    await this.tx(plan.organizationId, async (q) => {
      const rows = await q.query<{ id: string }>(
        `UPDATE agent_plans SET state=$3, plan_hash=$4, risk=$5, estimated_cost=$6, actual_cost=$7, updated_at=$8,
          explanation=$9, replan_count=$10, tool_calls=$11 WHERE id=$1 AND organization_id=$2 RETURNING id`,
        [plan.id, plan.organizationId, plan.state, plan.planHash, plan.risk, plan.estimatedCostMinor, plan.actualCostMinor, plan.updatedAt, plan.explanation, plan.replanCount, plan.toolCalls],
      );
      if (rows.length === 0) throw Errors.notFound("Plan not found");
      await q.query("DELETE FROM agent_plan_steps WHERE plan_id=$1 AND organization_id=$2", [plan.id, plan.organizationId]);
      for (const step of plan.steps) await insertStep(q, plan, step);
    });
  }

  async get(organizationId: string, id: string): Promise<StoredPlan | undefined> {
    return this.tx(organizationId, async (q) => {
      const rows = await q.query<PlanRow>("SELECT * FROM agent_plans WHERE id=$1 AND organization_id=$2", [id, organizationId]);
      const row = rows[0];
      if (!row) return undefined;
      const steps = await q.query<StepRow>("SELECT * FROM agent_plan_steps WHERE plan_id=$1 AND organization_id=$2 ORDER BY id", [id, organizationId]);
      return toPlan(row, steps.map(toStep));
    });
  }

  async addExecution(row: ExecutionRow): Promise<void> {
    await this.tx(row.organizationId, (q) => q.query(
      `INSERT INTO agent_step_executions (
        id, organization_id, plan_id, step_id, attempt, state, execution_id, result_hash, verification_state, started_at, completed_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [row.id, row.organizationId, row.planId, row.stepId, row.attempt, row.state, row.executionId ?? null, row.resultHash ?? null, row.verificationState, row.startedAt, row.completedAt ?? null],
    ));
  }

  async countExecuting(organizationId: string): Promise<number> {
    const rows = await this.tx(organizationId, (q) => q.query<{ count: string }>("SELECT count(*)::text AS count FROM agent_plans WHERE organization_id=$1 AND state='EXECUTING'", [organizationId]));
    return Number(rows[0]?.count ?? 0);
  }

  async tryLock(organizationId: string, resourceKey: string, planId: string): Promise<boolean> {
    const rows = await this.tx(organizationId, (q) => q.query<{ plan_id: string }>(
      `INSERT INTO agent_plan_locks (organization_id, resource_key, plan_id) VALUES ($1,$2,$3)
       ON CONFLICT (organization_id, resource_key) DO NOTHING RETURNING plan_id`,
      [organizationId, resourceKey, planId],
    ));
    if (rows.length > 0) return true;
    const existing = await this.tx(organizationId, (q) => q.query<{ plan_id: string }>("SELECT plan_id FROM agent_plan_locks WHERE organization_id=$1 AND resource_key=$2", [organizationId, resourceKey]));
    return existing[0]?.plan_id === planId;
  }

  async unlock(organizationId: string, resourceKey: string, planId: string): Promise<void> {
    await this.tx(organizationId, (q) => q.query("DELETE FROM agent_plan_locks WHERE organization_id=$1 AND resource_key=$2 AND plan_id=$3", [organizationId, resourceKey, planId]));
  }

  private tx<T>(organizationId: string, fn: (db: Querier) => Promise<T>): Promise<T> {
    return this.db.withTenant({ organizationId, userId: organizationId }, fn);
  }
}

interface PlanRow {
  id: string;
  organization_id: string;
  actor_id: string;
  parent_plan_id: string | null;
  plan_version: number;
  intent_hash: string;
  intent_summary: string;
  plan_hash: string;
  state: PlanState;
  risk: string;
  estimated_cost: number | null;
  actual_cost: number | null;
  policy_version: string;
  expires_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
  explanation: string;
  lineage_hashes: string[] | null;
  replan_count: number;
  tool_calls: number;
  objective_kind: string;
  constraints: Record<string, unknown>;
}

interface StepRow {
  id: string;
  capability_id: string;
  capability_version: string;
  source: CapabilitySource;
  purpose: string;
  input: Record<string, unknown>;
  dependencies: string[] | null;
  expected_output: string;
  risk: string;
  verification: string;
  schema_hash: string;
  provider_id: string | null;
  resource_key: string | null;
  state: StepState;
  verification_state: PlanStep["verificationState"];
  attempt: number;
  mutation: boolean;
  idempotent: boolean;
  cost_minor: number | null;
  execution_id: string | null;
  result_hash: string | null;
  result: Record<string, unknown> | null;
}

function planParams(plan: StoredPlan): unknown[] {
  return [
    plan.id, plan.organizationId, plan.actorId, plan.parentPlanId ?? null, plan.planVersion, plan.intentHash,
    plan.intentSummary, plan.planHash, plan.state, plan.risk, plan.estimatedCostMinor, plan.actualCostMinor,
    plan.policyVersion, plan.expiresAt, plan.createdAt, plan.updatedAt, plan.explanation, [...plan.lineageHashes],
    plan.replanCount, plan.toolCalls, plan.objectiveKind, JSON.stringify(plan.constraints),
  ];
}

async function insertStep(q: Querier, plan: StoredPlan, step: PlanStep): Promise<void> {
  await q.query(
    `INSERT INTO agent_plan_steps (
      id, plan_id, organization_id, capability_id, capability_version, source, purpose, input, dependencies,
      expected_output, risk, verification, schema_hash, provider_id, resource_key, state, verification_state,
      attempt, mutation, idempotent, cost_minor, execution_id, result_hash, result
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb)`,
    [
      step.id, plan.id, plan.organizationId, step.capabilityId, step.capabilityVersion, step.source, step.purpose,
      JSON.stringify(step.input), [...step.dependencies], step.expectedOutput, step.risk, step.verification, step.schemaHash,
      step.providerId ?? null, step.resourceKey ?? null, step.state, step.verificationState, step.attempt, step.mutation,
      step.idempotent, step.costMinor, step.executionId ?? null, step.resultHash ?? null, step.result ? JSON.stringify(step.result) : null,
    ],
  );
}

function toPlan(row: PlanRow, steps: PlanStep[]): StoredPlan {
  return {
    id: row.id,
    organizationId: row.organization_id,
    actorId: row.actor_id,
    ...(row.parent_plan_id ? { parentPlanId: row.parent_plan_id } : {}),
    planVersion: row.plan_version,
    intentHash: row.intent_hash,
    intentSummary: row.intent_summary,
    planHash: row.plan_hash,
    state: row.state,
    risk: row.risk,
    estimatedCostMinor: row.estimated_cost,
    actualCostMinor: row.actual_cost,
    policyVersion: row.policy_version,
    expiresAt: stamp(row.expires_at),
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
    explanation: row.explanation,
    steps,
    lineageHashes: row.lineage_hashes ?? [],
    replanCount: row.replan_count,
    toolCalls: row.tool_calls,
    objectiveKind: row.objective_kind,
    constraints: row.constraints ?? {},
  };
}

function toStep(row: StepRow): PlanStep {
  return {
    id: row.id,
    capabilityId: row.capability_id,
    capabilityVersion: row.capability_version,
    source: row.source,
    purpose: row.purpose,
    input: row.input ?? {},
    dependencies: row.dependencies ?? [],
    expectedOutput: row.expected_output,
    risk: row.risk,
    verification: row.verification,
    schemaHash: row.schema_hash,
    ...(row.provider_id ? { providerId: row.provider_id } : {}),
    ...(row.resource_key ? { resourceKey: row.resource_key } : {}),
    state: row.state,
    verificationState: row.verification_state,
    attempt: row.attempt,
    mutation: row.mutation,
    idempotent: row.idempotent,
    costMinor: row.cost_minor,
    ...(row.execution_id ? { executionId: row.execution_id } : {}),
    ...(row.result_hash ? { resultHash: row.result_hash } : {}),
    ...(row.result ? { result: row.result } : {}),
  };
}

function stamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
