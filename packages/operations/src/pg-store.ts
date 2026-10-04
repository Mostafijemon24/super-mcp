import type { Database, Querier } from "@super-mcp/database";
import { Errors } from "@super-mcp/core";
import { canTransition } from "./state.js";
import { applyClaim, type ClaimInput } from "./store.js";
import type {
  AuditRecord,
  ExecutionRecord,
  ExecutionState,
  HeldLock,
  LockRecord,
  ResourceRef,
  UsageRecord,
  AlertRecord,
} from "./types.js";

interface DbExecution {
  id: string;
  organization_id: string;
  plan_id: string | null;
  step_id: string | null;
  request_id: string;
  actor_id: string;
  capability_id: string;
  provider: string;
  connection_id: string | null;
  operation: string;
  target_key: string;
  target_binding: string;
  idempotency_key: string;
  idempotency_expires_at: Date | string;
  state: ExecutionState;
  lease_owner: string | null;
  lease_expires_at: Date | string | null;
  fencing_token: string | number;
  attempt: number;
  max_attempts: number;
  queued_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  heartbeat_at: Date | string | null;
  not_before: Date | string | null;
  last_error_code: string | null;
  result_hash: string | null;
  approval_id: string | null;
  approval_hash: string | null;
  approval_expires_at: Date | string | null;
  plan_hash: string | null;
  capability_hash: string;
  policy_version: string;
  mutation: boolean;
  idempotent: boolean;
  high_risk: boolean;
  provider_sent: boolean;
  verification_state: ExecutionRecord["verificationState"];
  pending_verified: boolean | null;
  estimated_cost_minor: number | null;
  actual_cost_minor: number | null;
  environment: ExecutionRecord["environment"];
  resource_environment: ExecutionRecord["environment"];
  parent_execution_id: string | null;
  crash_point: ExecutionRecord["crashPoint"];
  kind: ExecutionRecord["kind"];
  lock_mode: ExecutionRecord["lockMode"];
  held_locks: HeldLock[] | string;
  resources: ResourceRef[] | string;
}

const CLEAR_LEASE = new Set<ExecutionState>([
  "COMPLETED", "FAILED", "CANCELED", "EXPIRED", "DEAD_LETTER", "UNKNOWN", "RECOVERY_REQUIRED", "RETRY_WAIT", "WAITING", "QUEUED",
]);

/**
 * Postgres is the authoritative queue. Claim uses FOR UPDATE SKIP LOCKED and
 * the same claim decision as the in-memory store.
 */
export class PgControlStore {
  constructor(private readonly db: Database) {}

  async insert(row: ExecutionRecord): Promise<void> {
    await this.tx(row.organizationId, (q) => q.query(
      `INSERT INTO control_executions (
        id, organization_id, plan_id, step_id, request_id, actor_id, capability_id, provider, connection_id,
        operation, target_key, target_binding, idempotency_key, idempotency_expires_at, state, lease_owner,
        lease_expires_at, fencing_token, attempt, max_attempts, queued_at, started_at, completed_at, heartbeat_at,
        not_before, last_error_code, result_hash, approval_id, approval_hash, approval_expires_at, plan_hash,
        capability_hash, policy_version, mutation, idempotent, high_risk, provider_sent, verification_state,
        pending_verified, estimated_cost_minor, actual_cost_minor, environment, resource_environment,
        parent_execution_id, crash_point, kind, lock_mode, held_locks, resources
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,
        $10,$11,$12,$13,$14,$15,$16,
        $17,$18,$19,$20,$21,$22,$23,$24,
        $25,$26,$27,$28,$29,$30,$31,
        $32,$33,$34,$35,$36,$37,$38,
        $39,$40,$41,$42,$43,
        $44,$45,$46,$47,$48::jsonb,$49::jsonb
      )`,
      executionParams(row),
    ));
  }

  async get(organizationId: string, id: string): Promise<ExecutionRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<DbExecution>("SELECT * FROM control_executions WHERE id = $1 AND organization_id = $2", [id, organizationId]));
    return rows[0] ? fromDb(rows[0]) : undefined;
  }

  async findIdempotent(organizationId: string, key: string): Promise<ExecutionRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<DbExecution>(
      "SELECT * FROM control_executions WHERE organization_id = $1 AND idempotency_key = $2",
      [organizationId, key],
    ));
    return rows[0] ? fromDb(rows[0]) : undefined;
  }

  async retargetIdempotency(organizationId: string, id: string, key: string): Promise<void> {
    await this.tx(organizationId, (q) => q.query(
      "UPDATE control_executions SET idempotency_key = $3 WHERE id = $1 AND organization_id = $2",
      [id, organizationId, key],
    ));
  }

  async list(organizationId: string): Promise<ExecutionRecord[]> {
    const rows = await this.tx(organizationId, (q) => q.query<DbExecution>(
      "SELECT * FROM control_executions WHERE organization_id = $1 ORDER BY queued_at, id",
      [organizationId],
    ));
    return rows.map(fromDb);
  }

  /**
   * Next tenant that has claimable work. The row's organization is the tenant.
   * Claim, heartbeat, and completion still run under that tenant's RLS scope.
   */
  async discoverOrganization(now: string): Promise<string | undefined> {
    const rows = await this.db.query<{ organization_id: string | null }>(
      "SELECT control_next_organization($1::timestamptz) AS organization_id",
      [now],
    );
    const organizationId = rows[0]?.organization_id;
    return organizationId ?? undefined;
  }

  async claim(input: ClaimInput): Promise<ExecutionRecord | undefined> {
    if (!input.organizationId) throw Errors.validation("tenant context missing");
    const now = new Date(input.now).toISOString();
    return this.tx(input.organizationId, async (q) => {
      const rows = await q.query<DbExecution>(
        `SELECT * FROM control_executions
         WHERE organization_id = $1
           AND (
             (state IN ('QUEUED', 'WAITING', 'RETRY_WAIT') AND (not_before IS NULL OR not_before <= $2::timestamptz))
             OR (state IN ('CLAIMED', 'RUNNING', 'VERIFYING') AND lease_expires_at IS NOT NULL AND lease_expires_at <= $2::timestamptz)
           )
         ORDER BY queued_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        [input.organizationId, now],
      );
      const row = rows[0];
      if (!row) return undefined;
      const next = applyClaim(fromDb(row), input);
      await q.query(
        `UPDATE control_executions SET
          state = $3, fencing_token = $4, attempt = $5, lease_owner = $6, lease_expires_at = $7,
          heartbeat_at = $8, last_error_code = $9
         WHERE id = $1 AND organization_id = $2`,
        [next.id, next.organizationId, next.state, next.fencingToken, next.attempt, next.leaseOwner, next.leaseExpiresAt, next.heartbeatAt, next.lastErrorCode],
      );
      return next;
    });
  }

  async patch(input: {
    organizationId: string;
    id: string;
    workerId: string;
    fencingToken: number;
    patch: Partial<ExecutionRecord>;
  }): Promise<ExecutionRecord> {
    return this.tx(input.organizationId, async (q) => {
      const current = await this.must(q, input.organizationId, input.id);
      if (current.fencingToken !== input.fencingToken || current.leaseOwner !== input.workerId) throw Errors.leaseFenced();
      Object.assign(current, input.patch);
      await persist(q, current);
      return current;
    });
  }

  async heartbeat(input: {
    organizationId: string;
    id: string;
    workerId: string;
    fencingToken: number;
    leaseExpiresAt: string;
    now: string;
  }): Promise<ExecutionRecord | undefined> {
    const rows = await this.tx(input.organizationId, (q) => q.query<DbExecution>(
      `UPDATE control_executions SET lease_expires_at = $5, heartbeat_at = $6
       WHERE id = $1 AND organization_id = $2 AND lease_owner = $3 AND fencing_token = $4
       RETURNING *`,
      [input.id, input.organizationId, input.workerId, input.fencingToken, input.leaseExpiresAt, input.now],
    ));
    return rows[0] ? fromDb(rows[0]) : undefined;
  }

  async transition(input: {
    organizationId: string;
    id: string;
    workerId: string;
    fencingToken: number;
    from: readonly ExecutionState[];
    to: ExecutionState;
    patch?: Partial<ExecutionRecord>;
  }): Promise<ExecutionRecord> {
    return this.tx(input.organizationId, async (q) => {
      const current = await this.must(q, input.organizationId, input.id);
      if (current.fencingToken !== input.fencingToken || current.leaseOwner !== input.workerId) throw Errors.leaseFenced();
      if (!input.from.includes(current.state) || !canTransition(current.state, input.to)) {
        throw Errors.conflict("Invalid execution transition", { from: current.state, to: input.to });
      }
      Object.assign(current, input.patch ?? {}, { state: input.to });
      if (CLEAR_LEASE.has(input.to)) {
        current.leaseOwner = null;
        current.leaseExpiresAt = null;
      }
      await persist(q, current);
      return current;
    });
  }

  async operatorTransition(input: {
    organizationId: string;
    id: string;
    to: ExecutionState;
    patch?: Partial<ExecutionRecord>;
  }): Promise<ExecutionRecord> {
    return this.tx(input.organizationId, async (q) => {
      const current = await this.must(q, input.organizationId, input.id);
      if (!canTransition(current.state, input.to)) throw Errors.conflict("Invalid execution transition", { from: current.state, to: input.to });
      Object.assign(current, input.patch ?? {}, { state: input.to });
      current.fencingToken += 1;
      current.leaseOwner = null;
      current.leaseExpiresAt = null;
      await persist(q, current);
      return current;
    });
  }

  async tryLock(input: {
    organizationId: string;
    resourceType: string;
    resourceId: string;
    owner: string;
    executionId: string;
    expiresAt: string;
    now: number;
  }): Promise<{ ok: true; fencingToken: number } | { ok: false }> {
    return this.tx(input.organizationId, async (q) => {
      const rows = await q.query<{ fencing_token: string | number; expires_at: Date | string; execution_id: string }>(
        `SELECT fencing_token, expires_at, execution_id FROM control_locks
         WHERE organization_id = $1 AND resource_type = $2 AND resource_id = $3
         FOR UPDATE`,
        [input.organizationId, input.resourceType, input.resourceId],
      );
      const existing = rows[0];
      const expiresAt = existing ? new Date(existing.expires_at).getTime() : 0;
      if (existing && expiresAt > input.now && existing.execution_id !== input.executionId) return { ok: false };
      const fencingToken = existing ? Number(existing.fencing_token) + 1 : 1;
      if (existing) {
        await q.query(
          `UPDATE control_locks SET lock_owner = $4, fencing_token = $5, expires_at = $6, execution_id = $7
           WHERE organization_id = $1 AND resource_type = $2 AND resource_id = $3`,
          [input.organizationId, input.resourceType, input.resourceId, input.owner, fencingToken, input.expiresAt, input.executionId],
        );
      } else {
        await q.query(
          `INSERT INTO control_locks (organization_id, resource_type, resource_id, lock_owner, fencing_token, expires_at, execution_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [input.organizationId, input.resourceType, input.resourceId, input.owner, fencingToken, input.expiresAt, input.executionId],
        );
      }
      return { ok: true, fencingToken };
    });
  }

  async getLock(organizationId: string, resourceType: string, resourceId: string): Promise<LockRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<{
      lock_owner: string;
      fencing_token: string | number;
      expires_at: Date | string;
      execution_id: string;
    }>(
      `SELECT lock_owner, fencing_token, expires_at, execution_id FROM control_locks
       WHERE organization_id = $1 AND resource_type = $2 AND resource_id = $3`,
      [organizationId, resourceType, resourceId],
    ));
    const row = rows[0];
    if (!row) return undefined;
    return {
      organizationId,
      resourceType,
      resourceId,
      lockOwner: row.lock_owner,
      fencingToken: Number(row.fencing_token),
      expiresAt: iso(row.expires_at),
      executionId: row.execution_id,
    };
  }

  async releaseLock(input: {
    organizationId: string;
    resourceType: string;
    resourceId: string;
    owner: string;
    fencingToken: number;
  }): Promise<boolean> {
    const rows = await this.tx(input.organizationId, (q) => q.query<{ resource_id: string }>(
      `DELETE FROM control_locks
       WHERE organization_id = $1 AND resource_type = $2 AND resource_id = $3 AND lock_owner = $4 AND fencing_token = $5
       RETURNING resource_id`,
      [input.organizationId, input.resourceType, input.resourceId, input.owner, input.fencingToken],
    ));
    return rows.length > 0;
  }

  async appendAudit(row: AuditRecord): Promise<void> {
    await this.tx(row.organizationId, (q) => q.query(
      `INSERT INTO control_audit (
        id, organization_id, execution_id, plan_id, actor_id, provider, capability_id, action, outcome, prev_hash, row_hash, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [row.id, row.organizationId, row.executionId, row.planId, row.actorId, row.provider, row.capabilityId, row.action, row.outcome, row.prevHash, row.rowHash, row.createdAt],
    ));
  }

  async listAudit(organizationId: string): Promise<AuditRecord[]> {
    const rows = await this.tx(organizationId, (q) => q.query<{
      id: string;
      execution_id: string | null;
      plan_id: string | null;
      actor_id: string;
      provider: string | null;
      capability_id: string | null;
      action: string;
      outcome: string;
      prev_hash: string;
      row_hash: string;
      created_at: Date | string;
    }>("SELECT * FROM control_audit WHERE organization_id = $1 ORDER BY created_at, id", [organizationId]));
    return rows.map((row) => ({
      id: row.id,
      organizationId,
      executionId: row.execution_id,
      planId: row.plan_id,
      actorId: row.actor_id,
      provider: row.provider,
      capabilityId: row.capability_id,
      action: row.action,
      outcome: row.outcome,
      prevHash: row.prev_hash,
      rowHash: row.row_hash,
      createdAt: iso(row.created_at),
    }));
  }

  async headHash(organizationId: string): Promise<string> {
    const rows = await this.tx(organizationId, (q) => q.query<{ row_hash: string }>(
      "SELECT row_hash FROM control_audit WHERE organization_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
      [organizationId],
    ));
    return rows[0]?.row_hash ?? "genesis";
  }

  async appendUsage(row: UsageRecord): Promise<void> {
    await this.tx(row.organizationId, (q) => q.query(
      `INSERT INTO control_usage (id, organization_id, execution_id, capability_id, provider, units, estimated_cost, actual_cost, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [row.id, row.organizationId, row.executionId, row.capabilityId, row.provider, row.units, row.estimatedCost, row.actualCost, row.createdAt],
    ));
  }

  async listUsage(organizationId: string): Promise<UsageRecord[]> {
    const rows = await this.tx(organizationId, (q) => q.query<{
      id: string;
      execution_id: string;
      capability_id: string;
      provider: string;
      units: number;
      estimated_cost: number | null;
      actual_cost: number | null;
      created_at: Date | string;
    }>("SELECT * FROM control_usage WHERE organization_id = $1 ORDER BY created_at, id", [organizationId]));
    return rows.map((row) => ({
      id: row.id,
      organizationId,
      executionId: row.execution_id,
      capabilityId: row.capability_id,
      provider: row.provider,
      units: row.units,
      estimatedCost: row.estimated_cost,
      actualCost: row.actual_cost,
      createdAt: iso(row.created_at),
    }));
  }

  async appendAlert(row: AlertRecord): Promise<void> {
    await this.tx(row.organizationId, (q) => q.query(
      "INSERT INTO control_alerts (id, organization_id, kind, code, created_at) VALUES ($1,$2,$3,$4,$5)",
      [row.id, row.organizationId, row.kind, row.code, row.createdAt],
    ));
  }

  async purgeExecutions(organizationId: string, ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const rows = await this.tx(organizationId, (q) => q.query<{ id: string }>(
      `DELETE FROM control_executions
       WHERE organization_id = $1 AND id = ANY($2::text[])
         AND state IN ('COMPLETED', 'FAILED', 'CANCELED', 'EXPIRED', 'DEAD_LETTER')
       RETURNING id`,
      [organizationId, ids],
    ));
    return rows.length;
  }

  async purgeAuditBefore(organizationId: string, beforeIso: string): Promise<number> {
    const rows = await this.tx(organizationId, async (q) => {
      await q.query("SELECT set_config('app.retention_before', $1, true)", [beforeIso]);
      return q.query<{ id: string }>(
        "DELETE FROM control_audit WHERE organization_id = $1 AND created_at < $2::timestamptz RETURNING id",
        [organizationId, beforeIso],
      );
    });
    return rows.length;
  }

  async replaceOrganization(input: {
    organizationId: string;
    executions: readonly ExecutionRecord[];
    audit: readonly AuditRecord[];
    usage: readonly UsageRecord[];
  }): Promise<void> {
    await this.tx(input.organizationId, async (q) => {
      await q.query("DELETE FROM control_usage WHERE organization_id = $1", [input.organizationId]);
      await q.query("SELECT set_config('app.retention_before', $1, true)", ["9999-01-01T00:00:00.000Z"]);
      await q.query("DELETE FROM control_audit WHERE organization_id = $1", [input.organizationId]);
      await q.query("DELETE FROM control_locks WHERE organization_id = $1", [input.organizationId]);
      await q.query("DELETE FROM control_executions WHERE organization_id = $1", [input.organizationId]);
      for (const row of input.executions) {
        if (row.organizationId === input.organizationId) await q.query(
          `INSERT INTO control_executions (
            id, organization_id, plan_id, step_id, request_id, actor_id, capability_id, provider, connection_id,
            operation, target_key, target_binding, idempotency_key, idempotency_expires_at, state, lease_owner,
            lease_expires_at, fencing_token, attempt, max_attempts, queued_at, started_at, completed_at, heartbeat_at,
            not_before, last_error_code, result_hash, approval_id, approval_hash, approval_expires_at, plan_hash,
            capability_hash, policy_version, mutation, idempotent, high_risk, provider_sent, verification_state,
            pending_verified, estimated_cost_minor, actual_cost_minor, environment, resource_environment,
            parent_execution_id, crash_point, kind, lock_mode, held_locks, resources
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48::jsonb,$49::jsonb
          )`,
          executionParams(row),
        );
      }
      for (const row of input.audit) {
        if (row.organizationId !== input.organizationId) continue;
        await q.query(
          `INSERT INTO control_audit (
            id, organization_id, execution_id, plan_id, actor_id, provider, capability_id, action, outcome, prev_hash, row_hash, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [row.id, row.organizationId, row.executionId, row.planId, row.actorId, row.provider, row.capabilityId, row.action, row.outcome, row.prevHash, row.rowHash, row.createdAt],
        );
      }
      for (const row of input.usage) {
        if (row.organizationId !== input.organizationId) continue;
        await q.query(
          `INSERT INTO control_usage (id, organization_id, execution_id, capability_id, provider, units, estimated_cost, actual_cost, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [row.id, row.organizationId, row.executionId, row.capabilityId, row.provider, row.units, row.estimatedCost, row.actualCost, row.createdAt],
        );
      }
    });
  }

  private async must(q: Querier, organizationId: string, id: string): Promise<ExecutionRecord> {
    const rows = await q.query<DbExecution>("SELECT * FROM control_executions WHERE id = $1 AND organization_id = $2 FOR UPDATE", [id, organizationId]);
    const row = rows[0];
    if (!row) throw Errors.notFound("Execution not found");
    return fromDb(row);
  }

  private tx<T>(organizationId: string, fn: (db: Querier) => Promise<T>): Promise<T> {
    return this.db.withTenant({ organizationId, userId: organizationId }, fn);
  }
}

async function persist(q: Querier, row: ExecutionRecord): Promise<void> {
  await q.query(
    `UPDATE control_executions SET
      state = $3, lease_owner = $4, lease_expires_at = $5, fencing_token = $6, attempt = $7,
      started_at = $8, completed_at = $9, heartbeat_at = $10, not_before = $11, last_error_code = $12,
      result_hash = $13, provider_sent = $14, verification_state = $15, pending_verified = $16,
      actual_cost_minor = $17, crash_point = $18, held_locks = $19::jsonb, idempotency_key = $20
     WHERE id = $1 AND organization_id = $2`,
    [
      row.id, row.organizationId, row.state, row.leaseOwner, row.leaseExpiresAt, row.fencingToken, row.attempt,
      row.startedAt, row.completedAt, row.heartbeatAt, row.notBefore, row.lastErrorCode, row.resultHash,
      row.providerSent, row.verificationState, row.pendingVerified, row.actualCostMinor, row.crashPoint,
      JSON.stringify(row.heldLocks), row.idempotencyKey,
    ],
  );
}

function executionParams(row: ExecutionRecord): unknown[] {
  return [
    row.id, row.organizationId, row.planId, row.stepId, row.requestId, row.actorId, row.capabilityId, row.provider, row.connectionId,
    row.operation, row.targetKey, row.targetBinding, row.idempotencyKey, row.idempotencyExpiresAt, row.state, row.leaseOwner,
    row.leaseExpiresAt, row.fencingToken, row.attempt, row.maxAttempts, row.queuedAt, row.startedAt, row.completedAt, row.heartbeatAt,
    row.notBefore, row.lastErrorCode, row.resultHash, row.approvalId, row.approvalHash, row.approvalExpiresAt, row.planHash,
    row.capabilityHash, row.policyVersion, row.mutation, row.idempotent, row.highRisk, row.providerSent, row.verificationState,
    row.pendingVerified, row.estimatedCostMinor, row.actualCostMinor, row.environment, row.resourceEnvironment,
    row.parentExecutionId, row.crashPoint, row.kind, row.lockMode, JSON.stringify(row.heldLocks), JSON.stringify(row.resources),
  ];
}

function fromDb(row: DbExecution): ExecutionRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    planId: row.plan_id,
    stepId: row.step_id,
    requestId: row.request_id,
    actorId: row.actor_id,
    capabilityId: row.capability_id,
    provider: row.provider,
    connectionId: row.connection_id,
    operation: row.operation,
    targetKey: row.target_key,
    targetBinding: row.target_binding,
    idempotencyKey: row.idempotency_key,
    idempotencyExpiresAt: iso(row.idempotency_expires_at),
    state: row.state,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at ? iso(row.lease_expires_at) : null,
    fencingToken: Number(row.fencing_token),
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    queuedAt: iso(row.queued_at),
    startedAt: row.started_at ? iso(row.started_at) : null,
    completedAt: row.completed_at ? iso(row.completed_at) : null,
    heartbeatAt: row.heartbeat_at ? iso(row.heartbeat_at) : null,
    notBefore: row.not_before ? iso(row.not_before) : null,
    lastErrorCode: row.last_error_code,
    resultHash: row.result_hash,
    approvalId: row.approval_id,
    approvalHash: row.approval_hash,
    approvalExpiresAt: row.approval_expires_at ? iso(row.approval_expires_at) : null,
    planHash: row.plan_hash,
    capabilityHash: row.capability_hash,
    policyVersion: row.policy_version,
    mutation: row.mutation,
    idempotent: row.idempotent,
    highRisk: row.high_risk,
    providerSent: row.provider_sent,
    verificationState: row.verification_state,
    pendingVerified: row.pending_verified,
    estimatedCostMinor: row.estimated_cost_minor,
    actualCostMinor: row.actual_cost_minor,
    environment: row.environment,
    resourceEnvironment: row.resource_environment,
    parentExecutionId: row.parent_execution_id,
    crashPoint: row.crash_point,
    kind: row.kind,
    lockMode: row.lock_mode,
    heldLocks: asJson<HeldLock[]>(row.held_locks),
    resources: asJson<ResourceRef[]>(row.resources),
  };
}

function asJson<T>(value: T | string): T {
  return typeof value === "string" ? JSON.parse(value) as T : value;
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
