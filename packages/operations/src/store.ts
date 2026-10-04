import { Errors } from "@super-mcp/core";
import { canTransition } from "./state.js";
import type {
  AlertRecord,
  AuditRecord,
  ExecutionRecord,
  ExecutionState,
  LockRecord,
  UsageRecord,
} from "./types.js";

const CLAIMABLE = new Set<ExecutionState>(["QUEUED", "WAITING", "RETRY_WAIT"]);
const LEASED = new Set<ExecutionState>(["CLAIMED", "RUNNING", "VERIFYING"]);
const TERMINAL_PURGE = new Set<ExecutionState>(["COMPLETED", "FAILED", "CANCELED", "EXPIRED", "DEAD_LETTER"]);

export interface ClaimInput {
  readonly organizationId: string;
  readonly workerId: string;
  readonly now: number;
  readonly leaseMs: number;
  readonly maxAttempts: number;
  readonly maxRetryDurationMs: number;
}

export type ControlStore = Pick<
  MemoryControlStore,
  | "insert"
  | "get"
  | "findIdempotent"
  | "retargetIdempotency"
  | "list"
  | "claim"
  | "patch"
  | "heartbeat"
  | "transition"
  | "operatorTransition"
  | "tryLock"
  | "getLock"
  | "releaseLock"
  | "appendAudit"
  | "listAudit"
  | "headHash"
  | "appendUsage"
  | "listUsage"
  | "appendAlert"
  | "purgeExecutions"
  | "purgeAuditBefore"
  | "replaceOrganization"
>;

function copy(row: ExecutionRecord): ExecutionRecord {
  return { ...row, heldLocks: row.heldLocks.map((lock) => ({ ...lock })), resources: row.resources.map((resource) => ({ ...resource })) };
}

export class MemoryControlStore {
  readonly executions = new Map<string, ExecutionRecord>();
  readonly locks = new Map<string, LockRecord>();
  readonly audit: AuditRecord[] = [];
  readonly usage: UsageRecord[] = [];
  readonly alerts: AlertRecord[] = [];
  insertAttempts = 0;
  outage = false;
  readonly lockOrder: string[] = [];
  private readonly chains = new Map<string, string>();

  async insert(row: ExecutionRecord): Promise<void> {
    this.insertAttempts += 1;
    if (this.outage) throw Errors.internal("database unavailable");
    this.executions.set(row.id, copy(row));
  }

  async get(organizationId: string, id: string): Promise<ExecutionRecord | undefined> {
    const row = this.executions.get(id);
    if (!row || row.organizationId !== organizationId) return undefined;
    return copy(row);
  }

  async findIdempotent(organizationId: string, key: string): Promise<ExecutionRecord | undefined> {
    for (const row of this.executions.values()) {
      if (row.organizationId === organizationId && row.idempotencyKey === key) return copy(row);
    }
    return undefined;
  }

  async retargetIdempotency(organizationId: string, id: string, key: string): Promise<void> {
    const row = this.executions.get(id);
    if (!row || row.organizationId !== organizationId) return;
    row.idempotencyKey = key;
  }

  async list(organizationId: string): Promise<ExecutionRecord[]> {
    return [...this.executions.values()].filter((row) => row.organizationId === organizationId).map(copy);
  }

  async claim(input: ClaimInput): Promise<ExecutionRecord | undefined> {
    if (!input.organizationId) throw Errors.validation("tenant context missing");
    const candidates = [...this.executions.values()]
      .filter((row) => row.organizationId === input.organizationId)
      .filter((row) => {
        const due = !row.notBefore || Date.parse(row.notBefore) <= input.now;
        if (CLAIMABLE.has(row.state) && due) return true;
        if (!LEASED.has(row.state) || !row.leaseExpiresAt) return false;
        return Date.parse(row.leaseExpiresAt) <= input.now;
      })
      .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id));
    const job = candidates[0];
    if (!job) return undefined;
    return copy(applyClaim(job, input));
  }

  async patch(input: {
    organizationId: string;
    id: string;
    workerId: string;
    fencingToken: number;
    patch: Partial<ExecutionRecord>;
  }): Promise<ExecutionRecord> {
    const row = this.owned(input.organizationId, input.id, input.workerId, input.fencingToken);
    if (!row) throw Errors.leaseFenced();
    Object.assign(row, input.patch);
    return copy(row);
  }

  async heartbeat(input: {
    organizationId: string;
    id: string;
    workerId: string;
    fencingToken: number;
    leaseExpiresAt: string;
    now: string;
  }): Promise<ExecutionRecord | undefined> {
    const row = this.owned(input.organizationId, input.id, input.workerId, input.fencingToken);
    if (!row) return undefined;
    row.leaseExpiresAt = input.leaseExpiresAt;
    row.heartbeatAt = input.now;
    return copy(row);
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
    const row = this.executions.get(input.id);
    if (!row || row.organizationId !== input.organizationId) throw Errors.notFound("Execution not found");
    if (row.fencingToken !== input.fencingToken || row.leaseOwner !== input.workerId) {
      throw Errors.leaseFenced();
    }
    if (!input.from.includes(row.state) || !canTransition(row.state, input.to)) {
      throw Errors.conflict("Invalid execution transition", { from: row.state, to: input.to });
    }
    Object.assign(row, input.patch ?? {}, { state: input.to });
    if (["COMPLETED", "FAILED", "CANCELED", "EXPIRED", "DEAD_LETTER", "UNKNOWN", "RECOVERY_REQUIRED", "RETRY_WAIT", "WAITING", "QUEUED"].includes(input.to)) {
      row.leaseOwner = null;
      row.leaseExpiresAt = null;
    }
    return copy(row);
  }

  async operatorTransition(input: {
    organizationId: string;
    id: string;
    to: ExecutionState;
    patch?: Partial<ExecutionRecord>;
  }): Promise<ExecutionRecord> {
    const row = this.executions.get(input.id);
    if (!row || row.organizationId !== input.organizationId) throw Errors.notFound("Execution not found");
    if (!canTransition(row.state, input.to)) throw Errors.conflict("Invalid execution transition", { from: row.state, to: input.to });
    Object.assign(row, input.patch ?? {}, { state: input.to });
    row.fencingToken += 1;
    row.leaseOwner = null;
    row.leaseExpiresAt = null;
    return copy(row);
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
    const key = lockKey(input.organizationId, input.resourceType, input.resourceId);
    const existing = this.locks.get(key);
    if (existing && Date.parse(existing.expiresAt) > input.now && existing.executionId !== input.executionId) {
      return { ok: false };
    }
    const fencingToken = existing ? existing.fencingToken + 1 : 1;
    this.lockOrder.push(`${input.resourceType}:${input.resourceId}`);
    this.locks.set(key, {
      organizationId: input.organizationId,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      lockOwner: input.owner,
      fencingToken,
      expiresAt: input.expiresAt,
      executionId: input.executionId,
    });
    return { ok: true, fencingToken };
  }

  async getLock(organizationId: string, resourceType: string, resourceId: string): Promise<LockRecord | undefined> {
    return this.locks.get(lockKey(organizationId, resourceType, resourceId));
  }

  async releaseLock(input: {
    organizationId: string;
    resourceType: string;
    resourceId: string;
    owner: string;
    fencingToken: number;
  }): Promise<boolean> {
    const key = lockKey(input.organizationId, input.resourceType, input.resourceId);
    const existing = this.locks.get(key);
    if (!existing || existing.lockOwner !== input.owner || existing.fencingToken !== input.fencingToken) return false;
    this.locks.delete(key);
    return true;
  }

  async appendAudit(row: AuditRecord): Promise<void> {
    this.audit.push(row);
    this.chains.set(row.organizationId, row.rowHash);
  }

  async listAudit(organizationId: string): Promise<AuditRecord[]> {
    return this.audit.filter((row) => row.organizationId === organizationId).map((row) => ({ ...row }));
  }

  async headHash(organizationId: string): Promise<string> {
    return this.chains.get(organizationId) ?? "genesis";
  }

  async appendUsage(row: UsageRecord): Promise<void> {
    this.usage.push(row);
  }

  async listUsage(organizationId: string): Promise<UsageRecord[]> {
    return this.usage.filter((row) => row.organizationId === organizationId).map((row) => ({ ...row }));
  }

  async appendAlert(row: AlertRecord): Promise<void> {
    this.alerts.push(row);
  }

  async listAlerts(organizationId: string): Promise<AlertRecord[]> {
    return this.alerts.filter((row) => row.organizationId === organizationId).map((row) => ({ ...row }));
  }

  async purgeExecutions(organizationId: string, ids: readonly string[]): Promise<number> {
    let removed = 0;
    for (const id of ids) {
      const row = this.executions.get(id);
      if (!row || row.organizationId !== organizationId || !TERMINAL_PURGE.has(row.state)) continue;
      this.executions.delete(id);
      removed += 1;
    }
    return removed;
  }

  async purgeAuditBefore(organizationId: string, beforeIso: string): Promise<number> {
    const before = Date.parse(beforeIso);
    const kept = this.audit.filter((row) => row.organizationId !== organizationId || Date.parse(row.createdAt) >= before);
    const removed = this.audit.length - kept.length;
    this.audit.splice(0, this.audit.length, ...kept);
    return removed;
  }

  async replaceOrganization(input: {
    organizationId: string;
    executions: readonly ExecutionRecord[];
    audit: readonly AuditRecord[];
    usage: readonly UsageRecord[];
  }): Promise<void> {
    for (const [id, row] of [...this.executions]) {
      if (row.organizationId === input.organizationId) this.executions.delete(id);
    }
    for (const row of input.executions) {
      if (row.organizationId !== input.organizationId) continue;
      this.executions.set(row.id, copy(row));
    }
    const others = this.audit.filter((row) => row.organizationId !== input.organizationId);
    this.audit.splice(0, this.audit.length, ...others, ...input.audit.filter((row) => row.organizationId === input.organizationId));
    const usage = this.usage.filter((row) => row.organizationId !== input.organizationId);
    this.usage.splice(0, this.usage.length, ...usage, ...input.usage.filter((row) => row.organizationId === input.organizationId));
    const head = [...input.audit].reverse().find((row) => row.organizationId === input.organizationId);
    this.chains.set(input.organizationId, head?.rowHash ?? "genesis");
  }

  private owned(organizationId: string, id: string, workerId: string, fencingToken: number): ExecutionRecord | undefined {
    const row = this.executions.get(id);
    if (!row || row.organizationId !== organizationId) return undefined;
    if (row.leaseOwner !== workerId || row.fencingToken !== fencingToken) return undefined;
    return row;
  }
}

/** Shared claim decision for the memory store and the Postgres store. */
export function applyClaim(job: ExecutionRecord, input: ClaimInput): ExecutionRecord {
  const nowIso = new Date(input.now).toISOString();
  const age = input.now - Date.parse(job.queuedAt);
  const resuming = job.providerSent && job.state === "VERIFYING";
  job.fencingToken += 1;
  if (job.providerSent && job.mutation && job.state === "RUNNING") {
    job.state = "RECOVERY_REQUIRED";
    job.leaseOwner = null;
    job.leaseExpiresAt = null;
    return job;
  }
  if (!resuming && (job.attempt + 1 > input.maxAttempts || age > input.maxRetryDurationMs) && job.state !== "QUEUED") {
    job.state = "DEAD_LETTER";
    job.leaseOwner = null;
    job.leaseExpiresAt = null;
    job.lastErrorCode = "RECOVERY_REQUIRED";
    return job;
  }
  if (!resuming) job.attempt += 1;
  job.state = "CLAIMED";
  job.leaseOwner = input.workerId;
  job.leaseExpiresAt = new Date(input.now + input.leaseMs).toISOString();
  job.heartbeatAt = nowIso;
  return job;
}

function lockKey(organizationId: string, resourceType: string, resourceId: string): string {
  return `${organizationId}\n${resourceType}\n${resourceId}`;
}

export const CLAIM_SQL = `
WITH next AS (
  SELECT id
  FROM control_executions
  WHERE organization_id = $1
    AND (
      (state IN ('QUEUED', 'WAITING', 'RETRY_WAIT') AND (not_before IS NULL OR not_before <= now()))
      OR (state IN ('CLAIMED', 'RUNNING', 'VERIFYING') AND lease_expires_at IS NOT NULL AND lease_expires_at <= now())
    )
  ORDER BY queued_at, id
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
UPDATE control_executions AS execution
SET fencing_token = execution.fencing_token + 1,
    state = 'CLAIMED',
    lease_owner = $2,
    lease_expires_at = now() + ($3::text || ' milliseconds')::interval,
    heartbeat_at = now(),
    attempt = CASE WHEN execution.provider_sent AND execution.state = 'VERIFYING' THEN execution.attempt ELSE execution.attempt + 1 END
FROM next
WHERE execution.id = next.id
  AND execution.organization_id = $1
RETURNING execution.id
`.trim();
