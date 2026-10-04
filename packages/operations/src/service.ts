import { prefixedId, Errors, type ErrorCode } from "@super-mcp/core";
import { redact, type EncryptedEnvelope, type LocalSecretKeyProvider } from "@super-mcp/security";
import { backoffMs, CircuitBreaker, RateLimiter } from "./rate.js";
import { auditHash, idempotencyKey, sha256 } from "./hash.js";
import { assessHealth, type HealthReport } from "./health.js";
import type { Clock } from "./clock.js";
import type { OperationsConfig } from "./config.js";
import { validateOperationsConfig } from "./config.js";
import { isActive } from "./state.js";
import type { ControlStore } from "./store.js";
import type { LiveWorld } from "./world.js";
import type {
  Actor,
  AlertRecord,
  AuditRecord,
  CrashPoint,
  EffectResult,
  ExecutionEffect,
  ExecutionKind,
  ExecutionRecord,
  ExecutionState,
  LockMode,
  OperationsMetrics,
  SubmitInput,
  UsageRecord,
  WorkerHealth,
  WorkerIdentity,
} from "./types.js";

const AMBIGUOUS = /^(latest|first|current)$/i;
const REASON = /^[A-Za-z0-9 ._-]{1,120}$/;

export class InjectedCrash extends Error {
  constructor(readonly point: CrashPoint) {
    super(`injected ${point}`);
    this.name = "InjectedCrash";
  }
}

function emptyMetrics(): OperationsMetrics {
  return {
    execution_started_total: 0,
    execution_completed_total: 0,
    execution_failed_total: 0,
    execution_unknown_total: 0,
    execution_recovery_total: 0,
    execution_duration_ms: [],
    queue_depth: 0,
    queue_wait_duration_ms: [],
    worker_lease_expired: 0,
    lock_conflict: 0,
    lock_wait: 0,
    quota_block: 0,
    rate_limit: 0,
    verification_failure: 0,
    approval_expired: 0,
  };
}

function kindOf(input: { provider: string; capabilityId: string }): ExecutionKind {
  if (input.provider === "planner" || input.capabilityId.startsWith("planner.")) return "planner";
  if (input.provider === "mcp" || input.provider === "external_mcp") return "mcp";
  if (input.provider === "media") return "media";
  if (input.provider === "deployment" || input.provider === "aws") return "deployment";
  return "general";
}

function cap(system: number, org: number | undefined): number {
  if (org === undefined || org < 0) return system;
  return Math.min(org, system);
}

export class ControlPlane {
  readonly metrics = emptyMetrics();
  readonly workers = new Map<string, WorkerHealth>();
  private readonly limiter: RateLimiter;
  private readonly circuit: CircuitBreaker;
  private readonly lastPoll = new Map<string, number>();
  private readonly config: OperationsConfig;

  constructor(
    private readonly store: ControlStore,
    private readonly world: LiveWorld,
    private readonly effect: ExecutionEffect,
    config: OperationsConfig,
    private readonly clock: Clock,
    private readonly keys?: LocalSecretKeyProvider,
  ) {
    this.config = validateOperationsConfig(config);
    this.limiter = new RateLimiter(this.config);
    this.circuit = new CircuitBreaker(this.config);
  }

  createWorker(input: { workerId: string; organizationId: string; system?: boolean }): WorkerIdentity {
    if (input.system || input.workerId === "SYSTEM" || input.workerId === "SYSTEM_CONTEXT") {
      throw Errors.forbidden("SYSTEM_CONTEXT cannot be requested by a caller");
    }
    if (!input.organizationId) throw Errors.validation("tenant context missing");
    return { workerId: input.workerId, organizationId: input.organizationId, system: false };
  }

  createSystemWorker(organizationId: string): WorkerIdentity {
    if (!organizationId) throw Errors.validation("tenant context missing");
    return { workerId: `system:${organizationId}`, organizationId, system: true };
  }

  /**
   * Record the facts stored on an execution the first time this process sees them.
   * A later live value is left in place, so capability, plan, and target drift still fail.
   */
  adoptSubmittedFacts(row: {
    planId: string | null;
    planHash: string | null;
    capabilityId: string;
    capabilityHash: string;
    targetKey: string;
    targetBinding: string;
  }): void {
    if (row.planId && row.planHash && !this.world.planHashes.has(row.planId)) this.world.planHashes.set(row.planId, row.planHash);
    if (!this.world.capabilityHashes.has(row.capabilityId)) this.world.capabilityHashes.set(row.capabilityId, row.capabilityHash);
    if (!this.world.targets.has(row.targetKey)) this.world.targets.set(row.targetKey, row.targetBinding);
  }

  hasActor(actorId: string): boolean {
    return this.world.permissions.has(actorId);
  }

  /** Keep an actor's permissions when this process already loaded them. */
  rememberActor(actorId: string, permissions: ReadonlySet<string>): void {
    if (!actorId || this.world.permissions.has(actorId)) return;
    this.world.permissions.set(actorId, new Set(permissions));
  }

  async submit(actor: Actor, input: SubmitInput): Promise<ExecutionRecord> {
    this.require(actor, "operations.execute");
    this.rate(actor, input.capabilityId, input.provider, input.connectionId);
    if (input.productionResource && this.config.environment !== "production") {
      throw Errors.conflict("Production resources cannot be used from this environment");
    }
    if (input.resourceEnvironment !== this.config.environment) {
      throw Errors.conflict("Resource environment does not match the process environment");
    }
    if (this.config.environment === "production" && input.mutation) {
      if (!input.approvalId) throw Errors.approvalRequired("Production mutation requires approval");
      if (AMBIGUOUS.test(input.targetBinding)) throw Errors.conflict("Production mutation requires an exact target");
    }
    const key = idempotencyKey([
      actor.organizationId,
      input.capabilityId,
      input.targetKey,
      input.operation,
      input.clientKey,
    ]);
    const existing = await this.store.findIdempotent(actor.organizationId, key);
    if (existing && Date.parse(existing.idempotencyExpiresAt) > this.clock.now()) return existing;
    if (existing) await this.store.retargetIdempotency(actor.organizationId, existing.id, `expired:${existing.id}`);
    await this.assertQuota(actor.organizationId, kindOf(input), true, input.estimatedCostMinor ?? 0);
    if (input.connectionId) {
      const connection = this.world.connections.get(input.connectionId);
      if (!connection || connection.state !== "ACTIVE") throw Errors.reauthRequired("Connection is not usable");
    }
    this.adoptSubmittedFacts({
      planId: input.planId ?? null,
      planHash: input.planHash ?? null,
      capabilityId: input.capabilityId,
      capabilityHash: input.capabilityHash,
      targetKey: input.targetKey,
      targetBinding: input.targetBinding,
    });
    const approval = input.approvalId ? this.world.approvals.get(input.approvalId) : undefined;
    const planHash = input.planId ? this.world.planHashes.get(input.planId) ?? null : null;
    const capabilityHash = this.world.capabilityHashes.get(input.capabilityId) ?? input.capabilityHash;
    const targetBinding = this.world.targets.get(input.targetKey) ?? input.targetBinding;
    const now = this.clock.iso();
    const row: ExecutionRecord = {
      id: prefixedId("smcp_exec"),
      organizationId: actor.organizationId,
      planId: input.planId ?? null,
      stepId: input.stepId ?? null,
      requestId: input.requestId,
      actorId: actor.actorId,
      capabilityId: input.capabilityId,
      provider: input.provider,
      connectionId: input.connectionId ?? null,
      operation: input.operation,
      targetKey: input.targetKey,
      targetBinding,
      idempotencyKey: key,
      idempotencyExpiresAt: new Date(this.clock.now() + this.config.idempotencyRetentionMs).toISOString(),
      state: "QUEUED",
      leaseOwner: null,
      leaseExpiresAt: null,
      fencingToken: 0,
      attempt: 0,
      maxAttempts: this.config.maxAttempts,
      queuedAt: now,
      startedAt: null,
      completedAt: null,
      heartbeatAt: null,
      notBefore: null,
      lastErrorCode: null,
      resultHash: null,
      approvalId: input.approvalId ?? null,
      approvalHash: input.approvalHash ?? approval?.hash ?? null,
      approvalExpiresAt: approval ? new Date(approval.expiresAt).toISOString() : null,
      planHash,
      capabilityHash,
      policyVersion: "operations-policy-1",
      mutation: input.mutation,
      idempotent: input.idempotent,
      highRisk: input.highRisk,
      providerSent: false,
      verificationState: "PENDING",
      pendingVerified: null,
      estimatedCostMinor: input.estimatedCostMinor ?? null,
      actualCostMinor: null,
      environment: this.config.environment,
      resourceEnvironment: input.resourceEnvironment,
      parentExecutionId: input.parentExecutionId ?? null,
      crashPoint: input.crashPoint ?? null,
      kind: kindOf(input),
      lockMode: input.highRisk ? "CONFLICT" : input.lockMode ?? "CONFLICT",
      heldLocks: [],
      resources: input.resources.map((resource) => ({ ...resource })),
    };
    await this.store.insert(row);
    await this.audit(row, actor.actorId, "queued", "QUEUED");
    this.metrics.queue_depth = (await this.store.list(actor.organizationId)).filter((item) => item.state === "QUEUED").length;
    if (this.metrics.queue_depth >= this.config.queueBacklogAlert) await this.alert(actor.organizationId, "queue_backlog", "QUEUE_DEPTH");
    return row;
  }

  async claim(worker: WorkerIdentity): Promise<ExecutionRecord | undefined> {
    if (!worker.organizationId) throw Errors.validation("tenant context missing");
    const last = this.lastPoll.get(worker.workerId) ?? Number.NEGATIVE_INFINITY;
    if (this.clock.now() - last < this.config.pollIntervalMs) return undefined;
    this.lastPoll.set(worker.workerId, this.clock.now());
    const row = await this.store.claim({
      organizationId: worker.organizationId,
      workerId: worker.workerId,
      now: this.clock.now(),
      leaseMs: this.config.leaseMs,
      maxAttempts: this.config.maxAttempts,
      maxRetryDurationMs: this.config.maxRetryDurationMs,
    });
    if (!row) return undefined;
    const health = this.healthOf(worker);
    health.heartbeatAt = this.clock.iso();
    health.active += row.state === "CLAIMED" ? 1 : 0;
    if (row.state === "RECOVERY_REQUIRED" || row.state === "DEAD_LETTER") {
      this.metrics.execution_recovery_total += 1;
      this.metrics.worker_lease_expired += 1;
      health.leaseExpired += 1;
      await this.alert(worker.organizationId, "worker_death", row.state);
      await this.audit(row, worker.workerId, "lease_expired", row.state);
    }
    return row;
  }

  async heartbeat(worker: WorkerIdentity, id: string, fencingToken: number): Promise<ExecutionRecord> {
    const updated = await this.store.heartbeat({
      organizationId: worker.organizationId,
      id,
      workerId: worker.workerId,
      fencingToken,
      leaseExpiresAt: new Date(this.clock.now() + this.config.leaseMs).toISOString(),
      now: this.clock.iso(),
    });
    if (!updated) throw Errors.leaseFenced();
    this.healthOf(worker).heartbeatAt = this.clock.iso();
    return updated;
  }

  async execute(worker: WorkerIdentity, id: string, fencingToken: number): Promise<ExecutionRecord> {
    let row = await this.must(worker.organizationId, id);
    if (row.fencingToken !== fencingToken || row.leaseOwner !== worker.workerId) throw Errors.leaseFenced();
    if (row.state === "RECOVERY_REQUIRED" || row.state === "DEAD_LETTER" || row.state === "UNKNOWN") return row;
    if (row.state === "RUNNING" || row.state === "VERIFYING") {
      const fence = await this.locksStillHeld(row);
      if (!fence) throw Errors.leaseFenced();
    }
    if (row.providerSent && row.state === "CLAIMED" && row.verificationState === "PENDING" && row.pendingVerified !== null) {
      const verifying = await this.store.transition({
        organizationId: row.organizationId,
        id: row.id,
        workerId: worker.workerId,
        fencingToken,
        from: ["CLAIMED"],
        to: "VERIFYING",
      });
      return this.finish(worker, verifying, fencingToken);
    }
    if (row.state !== "CLAIMED") throw Errors.conflict("Invalid execution transition", { from: row.state, to: "RUNNING" });
    const failure = await this.revalidate(row);
    if (failure) return this.failClosed(worker, row, fencingToken, failure);
    if (row.mutation && row.resources.length > 0) {
      const locked = await this.acquire(worker, row);
      if (!locked.ok) return this.onLockDenied(worker, row, fencingToken);
      row = locked.row;
    }
    row = await this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["CLAIMED"],
      to: "RUNNING",
      patch: { startedAt: row.startedAt ?? this.clock.iso(), heldLocks: row.heldLocks },
    });
    this.metrics.execution_started_total += 1;
    if (row.startedAt) this.pushSample(this.metrics.queue_wait_duration_ms, Date.parse(row.startedAt) - Date.parse(row.queuedAt));
    if (row.crashPoint === "before_send" && !row.providerSent) {
      await this.store.patch({
        organizationId: row.organizationId,
        id: row.id,
        workerId: worker.workerId,
        fencingToken,
        patch: { crashPoint: null },
      });
      throw new InjectedCrash("before_send");
    }
    if (this.circuit.open(row.provider, this.clock.now())) {
      this.metrics.rate_limit += 1;
      await this.alert(row.organizationId, "provider_failure", "CIRCUIT_OPEN");
      return this.failRetry(worker, row, fencingToken, "RATE_LIMITED");
    }
    let result: EffectResult;
    try {
      result = await this.effect.perform(row);
    } catch (error) {
      if (error instanceof InjectedCrash) throw error;
      this.circuit.failure(row.provider, this.clock.now());
      await this.alert(row.organizationId, "provider_failure", "PROVIDER_TIMEOUT");
      if (row.mutation) return this.markUnknown(worker, row, fencingToken, "RECOVERY_REQUIRED");
      return this.failRetry(worker, row, fencingToken, "PLAN_EXECUTION_FAILED");
    }
    this.circuit.success(row.provider);
    const sentPatch = {
      providerSent: true,
      pendingVerified: result.verified,
      resultHash: result.outputHash ?? sha256(row.id),
      actualCostMinor: result.actualCostMinor === undefined ? null : result.actualCostMinor,
    };
    if (row.crashPoint === "after_send") {
      await this.markUnknown(worker, await this.reload(row), fencingToken, "RECOVERY_REQUIRED", sentPatch);
      throw new InjectedCrash("after_send");
    }
    if (result.sessionLost) return this.markRecovery(worker, await this.reload(row), fencingToken, "BROWSER_SESSION_LOST", sentPatch);
    if (result.unknown) return this.markUnknown(worker, await this.reload(row), fencingToken, "RECOVERY_REQUIRED", sentPatch);
    row = await this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["RUNNING"],
      to: "VERIFYING",
      patch: sentPatch,
    });
    if (row.crashPoint === "during_verify") throw new InjectedCrash("during_verify");
    return this.finish(worker, row, fencingToken);
  }

  async tick(worker: WorkerIdentity): Promise<ExecutionRecord | undefined> {
    let last: ExecutionRecord | undefined;
    for (let slot = 0; slot < this.config.workerConcurrency; slot += 1) {
      const claimed = await this.claim(worker);
      if (!claimed) return last;
      if (claimed.state !== "CLAIMED") return claimed;
      last = await this.execute(worker, claimed.id, claimed.fencingToken);
    }
    return last;
  }

  async status(actor: Actor, id: string): Promise<ExecutionRecord> {
    this.require(actor, "operations.read");
    this.rate(actor, "operations.status", "operations", null);
    const row = await this.store.get(actor.organizationId, id);
    if (!row) throw Errors.notFound("Execution not found");
    return row;
  }

  async recover(actor: Actor, id: string, action: "retry-safe" | "reconcile" | "cancel" | "resolve", reason: string): Promise<ExecutionRecord> {
    this.require(actor, "operations.recover");
    if (!REASON.test(reason) || /sk-|bearer|token|password/i.test(reason)) {
      throw Errors.validation("Recovery reason must be a short non-secret explanation");
    }
    this.rate(actor, "operations.recover", "operations", null);
    const row = await this.must(actor.organizationId, id);
    if (action === "retry-safe") {
      if (row.mutation && !row.idempotent) throw Errors.recoveryRequired("Mutation retry requires idempotency");
      if (row.providerSent && row.mutation) throw Errors.recoveryRequired("Possibly sent mutation cannot be retried");
      const next = await this.store.operatorTransition({
        organizationId: row.organizationId,
        id,
        to: "QUEUED",
        patch: { lastErrorCode: null, notBefore: null },
      });
      await this.audit(next, actor.actorId, "retry_safe", sha256(reason));
      return next;
    }
    if (action === "reconcile") {
      const next = await this.store.operatorTransition({
        organizationId: row.organizationId,
        id,
        to: "RECOVERY_REQUIRED",
        patch: { lastErrorCode: "RECOVERY_REQUIRED" },
      });
      await this.audit(next, actor.actorId, "reconcile", sha256(reason));
      return next;
    }
    const next = await this.store.operatorTransition({
      organizationId: row.organizationId,
      id,
      to: "CANCELED",
      patch: { lastErrorCode: action === "resolve" ? "RESOLVED" : "CANCELED", completedAt: this.clock.iso() },
    });
    await this.audit(next, actor.actorId, action, sha256(reason));
    return next;
  }

  async noteSecretAccess(input: { actorId: string; organizationId: string; connectionId: string; purpose: string; secret: string }): Promise<void> {
    if (!input.secret) throw Errors.validation("Secret is empty");
    const row = await this.store.list(input.organizationId).then((rows) => rows[0]);
    const basis: ExecutionRecord = row ?? {
      id: "none",
      organizationId: input.organizationId,
      planId: null,
      stepId: null,
      requestId: "secret",
      actorId: input.actorId,
      capabilityId: "secret",
      provider: "vault",
      connectionId: input.connectionId,
      operation: "access",
      targetKey: input.connectionId,
      targetBinding: input.connectionId,
      idempotencyKey: "none",
      idempotencyExpiresAt: this.clock.iso(),
      state: "QUEUED",
      leaseOwner: null,
      leaseExpiresAt: null,
      fencingToken: 0,
      attempt: 0,
      maxAttempts: 1,
      queuedAt: this.clock.iso(),
      startedAt: null,
      completedAt: null,
      heartbeatAt: null,
      notBefore: null,
      lastErrorCode: null,
      resultHash: null,
      approvalId: null,
      approvalHash: null,
      approvalExpiresAt: null,
      planHash: null,
      capabilityHash: "none",
      policyVersion: "operations-policy-1",
      mutation: false,
      idempotent: true,
      highRisk: false,
      providerSent: false,
      verificationState: "PENDING",
      pendingVerified: null,
      estimatedCostMinor: null,
      actualCostMinor: null,
      environment: this.config.environment,
      resourceEnvironment: this.config.environment,
      parentExecutionId: null,
      crashPoint: null,
      kind: "general",
      lockMode: "CONFLICT",
      heldLocks: [],
      resources: [],
    };
    await this.audit(basis, input.actorId, "secret_access", input.purpose);
  }

  async verifyAudit(organizationId: string): Promise<boolean> {
    const rows = await this.store.listAudit(organizationId);
    let prev = "genesis";
    for (const row of rows) {
      const { prevHash, rowHash, ...body } = row;
      if (prevHash !== prev) return false;
      if (auditHash(prev, body) !== rowHash) return false;
      prev = rowHash;
    }
    return true;
  }

  async searchAudit(actor: Actor, filter: {
    from?: string;
    to?: string;
    planId?: string;
    executionId?: string;
    actorId?: string;
    provider?: string;
    capabilityId?: string;
    outcome?: string;
  }): Promise<AuditRecord[]> {
    this.require(actor, "operations.read");
    const rows = await this.store.listAudit(actor.organizationId);
    return rows.filter((row) => {
      if (filter.from && row.createdAt < filter.from) return false;
      if (filter.to && row.createdAt > filter.to) return false;
      if (filter.planId && row.planId !== filter.planId) return false;
      if (filter.executionId && row.executionId !== filter.executionId) return false;
      if (filter.actorId && row.actorId !== filter.actorId) return false;
      if (filter.provider && row.provider !== filter.provider) return false;
      if (filter.capabilityId && row.capabilityId !== filter.capabilityId) return false;
      if (filter.outcome && row.outcome !== filter.outcome) return false;
      return true;
    }).map((row) => redact(row) as AuditRecord);
  }

  async purge(actor: Actor): Promise<{ executions: number; audit: number }> {
    this.require(actor, "operations.recover");
    const now = this.clock.now();
    const rows = await this.store.list(actor.organizationId);
    const ids = rows.filter((row) => {
      if (row.state === "RECOVERY_REQUIRED" || row.state === "UNKNOWN" || isActive(row.state)) return false;
      const age = now - Date.parse(row.completedAt ?? row.queuedAt);
      if (row.state === "DEAD_LETTER") return age >= this.config.deadLetterRetentionMs;
      return age >= this.config.executionRetentionMs;
    }).map((row) => row.id);
    const executions = await this.store.purgeExecutions(actor.organizationId, ids);
    const audit = await this.store.purgeAuditBefore(actor.organizationId, new Date(now - this.config.auditRetentionMs).toISOString());
    await this.auditPlaceholder(actor, "purged", `executions:${executions};audit:${audit}`);
    return { executions, audit };
  }

  async snapshot(organizationId: string): Promise<string> {
    if (!this.keys) throw Errors.validation("Secret key provider is required for backup");
    const body = JSON.stringify({
      organizationId,
      takenAt: this.clock.iso(),
      executions: await this.store.list(organizationId),
      audit: await this.store.listAudit(organizationId),
      usage: await this.store.listUsage(organizationId),
    });
    return JSON.stringify(this.keys.encrypt(body, organizationId));
  }

  async restore(organizationId: string, envelopeJson: string): Promise<void> {
    if (!this.keys) throw Errors.validation("Secret key provider is required for restore");
    const body = this.keys.decrypt(JSON.parse(envelopeJson) as EncryptedEnvelope, organizationId);
    const parsed = JSON.parse(body) as { organizationId: string; executions: ExecutionRecord[]; audit: AuditRecord[]; usage: UsageRecord[] };
    if (parsed.organizationId !== organizationId) throw Errors.forbidden("Snapshot tenant does not match");
    await this.store.replaceOrganization(parsed);
  }

  health(input: { database: boolean; queue: boolean; secretProvider: boolean; optionalProvidersMissing: boolean }): HealthReport {
    return assessHealth({
      processAlive: true,
      database: input.database,
      queue: input.queue,
      configValid: true,
      secretProvider: input.secretProvider,
      optionalProvidersMissing: input.optionalProvidersMissing,
      degraded: this.metrics.worker_lease_expired > 0,
      recovering: this.metrics.execution_recovery_total > 0,
    });
  }

  rateKeys(actor: Actor, capabilityId: string, provider: string, connectionId?: string | null): string[] {
    return this.limiter.keysFor({
      organizationId: actor.organizationId,
      actorId: actor.actorId,
      provider,
      connectionId,
      capabilityId,
    });
  }

  private async finish(worker: WorkerIdentity, row: ExecutionRecord, fencingToken: number): Promise<ExecutionRecord> {
    const verified = row.pendingVerified === true;
    if (!verified) {
      this.metrics.verification_failure += 1;
      await this.alert(row.organizationId, "verification_failure", "VERIFICATION");
      const failed = await this.store.transition({
        organizationId: row.organizationId,
        id: row.id,
        workerId: worker.workerId,
        fencingToken,
        from: ["VERIFYING", "CLAIMED"],
        to: row.pendingVerified === null ? "UNKNOWN" : "RECOVERY_REQUIRED",
        patch: { verificationState: row.pendingVerified === null ? "UNKNOWN" : "FAILED", lastErrorCode: "RECOVERY_REQUIRED" },
      });
      await this.release(worker, failed);
      return failed;
    }
    const completed = await this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["VERIFYING", "CLAIMED"],
      to: "COMPLETED",
      patch: { verificationState: "PASSED", completedAt: this.clock.iso(), lastErrorCode: null },
    });
    const duration = Date.parse(completed.completedAt ?? this.clock.iso()) - Date.parse(completed.startedAt ?? completed.queuedAt);
    this.pushSample(this.metrics.execution_duration_ms, duration);
    this.metrics.execution_completed_total += 1;
    await this.usage(completed);
    await this.release(worker, completed);
    await this.audit(completed, worker.workerId, "completed", "COMPLETED");
    return completed;
  }

  private async revalidate(row: ExecutionRecord): Promise<ErrorCode | undefined> {
    const permissions = this.world.permissions.get(row.actorId);
    if (!permissions || !permissions.has("operations.execute")) return "FORBIDDEN";
    if (this.world.deniedCapabilities.has(row.capabilityId)) return "POLICY_BLOCKED";
    if (row.mutation && row.highRisk && !row.approvalId) return "APPROVAL_REQUIRED";
    if (row.approvalId) {
      const approval = this.world.approvals.get(row.approvalId);
      if (!approval || approval.state !== "APPROVED" || approval.expiresAt <= this.clock.now()) {
        this.metrics.approval_expired += 1;
        return "APPROVAL_REQUIRED";
      }
      if (row.approvalHash && approval.hash !== row.approvalHash) return "CONFLICT";
    }
    if (row.planId && row.planHash && this.world.planHashes.get(row.planId) !== row.planHash) return "PLAN_STALE";
    if (this.world.capabilityHashes.get(row.capabilityId) !== row.capabilityHash) return "CAPABILITY_STALE";
    if (this.world.targets.get(row.targetKey) !== row.targetBinding) return "CONFLICT";
    if (row.connectionId && this.world.connections.get(row.connectionId)?.state !== "ACTIVE") return "REAUTH_REQUIRED";
    if (row.resourceEnvironment !== row.environment) return "CONFLICT";
    if (AMBIGUOUS.test(row.targetBinding) && row.mutation) return "CONFLICT";
    try {
      await this.assertQuota(row.organizationId, row.kind, false, row.estimatedCostMinor ?? 0);
    } catch {
      return "QUOTA_EXCEEDED";
    }
    return undefined;
  }

  private async assertQuota(organizationId: string, kind: ExecutionKind, asSubmit: boolean, extraCost: number): Promise<void> {
    const rows = (await this.store.list(organizationId)).filter((row) => isActive(row.state));
    const spent = (await this.store.listUsage(organizationId)).reduce((sum, usage) => sum + (usage.actualCost ?? usage.estimatedCost ?? 0), 0) + extraCost;
    const queued = rows.filter((row) => row.state === "QUEUED").length + (asSubmit ? 1 : 0);
    const concurrent = rows.filter((row) => row.state !== "QUEUED").length;
    const quota = this.world.orgQuota;
    const classCount = (value: ExecutionKind): number => rows.filter((row) => row.kind === value).length + (asSubmit ? 1 : 0);
    const blocked =
      (asSubmit && queued > cap(this.config.maxQueued, quota.queued)) ||
      (!asSubmit && concurrent > cap(this.config.maxConcurrent, quota.concurrent)) ||
      (kind === "planner" && classCount("planner") > cap(this.config.maxPlanner, quota.planner)) ||
      (kind === "mcp" && classCount("mcp") > cap(this.config.maxMcp, quota.mcp)) ||
      (kind === "media" && classCount("media") > cap(this.config.maxMedia, quota.media)) ||
      (kind === "deployment" && classCount("deployment") > cap(this.config.maxDeployment, quota.deployment)) ||
      this.world.storageUnits > cap(this.config.maxStorage, quota.storage) ||
      spent > cap(this.config.maxEstimatedCostMinor, quota.cost);
    if (blocked) {
      this.metrics.quota_block += 1;
      throw Errors.quotaExceeded();
    }
  }

  private async failClosed(worker: WorkerIdentity, row: ExecutionRecord, fencingToken: number, code: ErrorCode): Promise<ExecutionRecord> {
    if (code === "QUOTA_EXCEEDED") await this.alert(row.organizationId, "quota_abuse", code);
    const failed = await this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["CLAIMED"],
      to: "FAILED",
      patch: { lastErrorCode: code, completedAt: this.clock.iso() },
    });
    this.metrics.execution_failed_total += 1;
    this.healthOf(worker).failed += 1;
    await this.audit(failed, worker.workerId, "blocked", code);
    return failed;
  }

  private async onLockDenied(worker: WorkerIdentity, row: ExecutionRecord, fencingToken: number): Promise<ExecutionRecord> {
    const mode: LockMode = row.highRisk ? "CONFLICT" : row.lockMode;
    if (mode === "CONFLICT") {
      this.metrics.lock_conflict += 1;
      return this.failClosed(worker, row, fencingToken, "CONFLICT");
    }
    this.metrics.lock_wait += 1;
    const to: ExecutionState = mode === "WAIT" ? "WAITING" : "QUEUED";
    return this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["CLAIMED"],
      to,
      patch: { notBefore: new Date(this.clock.now() + backoffMs(row.attempt, row.fencingToken)).toISOString() },
    });
  }

  private async failRetry(worker: WorkerIdentity, row: ExecutionRecord, fencingToken: number, code: ErrorCode): Promise<ExecutionRecord> {
    const budget = row.attempt >= row.maxAttempts || this.clock.now() - Date.parse(row.queuedAt) > this.config.maxRetryDurationMs;
    const to: ExecutionState = budget ? "DEAD_LETTER" : "RETRY_WAIT";
    const failed = await this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["RUNNING"],
      to: "FAILED",
      patch: { lastErrorCode: code },
    });
    const next = await this.store.operatorTransition({
      organizationId: row.organizationId,
      id: row.id,
      to,
      patch: { notBefore: new Date(this.clock.now() + backoffMs(row.attempt, row.fencingToken)).toISOString(), lastErrorCode: code },
    });
    this.metrics.execution_failed_total += 1;
    await this.release(worker, failed);
    await this.audit(next, worker.workerId, budget ? "dead_letter" : "retry", code);
    return next;
  }

  private async markUnknown(
    worker: WorkerIdentity,
    row: ExecutionRecord,
    fencingToken: number,
    code: ErrorCode,
    patch: Partial<ExecutionRecord> = {},
  ): Promise<ExecutionRecord> {
    const next = await this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["RUNNING"],
      to: "UNKNOWN",
      patch: { ...patch, providerSent: true, lastErrorCode: code, verificationState: "UNKNOWN" },
    });
    this.metrics.execution_unknown_total += 1;
    await this.release(worker, next);
    await this.audit(next, worker.workerId, "unknown", code);
    return next;
  }

  private async markRecovery(
    worker: WorkerIdentity,
    row: ExecutionRecord,
    fencingToken: number,
    code: string,
    patch: Partial<ExecutionRecord>,
  ): Promise<ExecutionRecord> {
    const next = await this.store.transition({
      organizationId: row.organizationId,
      id: row.id,
      workerId: worker.workerId,
      fencingToken,
      from: ["RUNNING"],
      to: "RECOVERY_REQUIRED",
      patch: { ...patch, lastErrorCode: code, verificationState: "UNKNOWN" },
    });
    this.metrics.execution_recovery_total += 1;
    await this.release(worker, next);
    await this.audit(next, worker.workerId, "recovery", code);
    return next;
  }

  private async acquire(worker: WorkerIdentity, row: ExecutionRecord): Promise<{ ok: true; row: ExecutionRecord } | { ok: false }> {
    const ordered = [...row.resources].sort((a, b) => `${a.type}\0${a.id}`.localeCompare(`${b.type}\0${b.id}`));
    const held = [...row.heldLocks];
    for (const resource of ordered) {
      const result = await this.store.tryLock({
        organizationId: row.organizationId,
        resourceType: resource.type,
        resourceId: resource.id,
        owner: worker.workerId,
        executionId: row.id,
        expiresAt: new Date(this.clock.now() + this.config.lockMs).toISOString(),
        now: this.clock.now(),
      });
      if (!result.ok) {
        await this.releaseHeld(worker, held);
        return { ok: false };
      }
      held.push({ type: resource.type, id: resource.id, fencingToken: result.fencingToken });
    }
    row.heldLocks = held;
    return { ok: true, row };
  }

  private async locksStillHeld(row: ExecutionRecord): Promise<boolean> {
    for (const held of row.heldLocks) {
      const current = await this.store.getLock(row.organizationId, held.type, held.id);
      if (!current || current.fencingToken !== held.fencingToken || current.executionId !== row.id) return false;
      if (Date.parse(current.expiresAt) <= this.clock.now()) return false;
    }
    return true;
  }

  private async release(worker: WorkerIdentity, row: ExecutionRecord): Promise<void> {
    await this.releaseHeld(worker, row.heldLocks);
  }

  private async releaseHeld(worker: WorkerIdentity, held: readonly { type: string; id: string; fencingToken: number }[]): Promise<void> {
    for (const lock of held) {
      await this.store.releaseLock({
        organizationId: worker.organizationId,
        resourceType: lock.type,
        resourceId: lock.id,
        owner: worker.workerId,
        fencingToken: lock.fencingToken,
      });
    }
  }

  private async usage(row: ExecutionRecord): Promise<void> {
    const usage: UsageRecord = {
      id: prefixedId("smcp_usage"),
      organizationId: row.organizationId,
      executionId: row.id,
      capabilityId: row.capabilityId,
      provider: row.provider,
      units: 1,
      estimatedCost: row.estimatedCostMinor,
      actualCost: row.actualCostMinor,
      createdAt: this.clock.iso(),
    };
    await this.store.appendUsage(usage);
    this.world.storageUnits += usage.units;
  }

  private async audit(row: ExecutionRecord, actorId: string, action: string, outcome: string): Promise<void> {
    const prev = await this.store.headHash(row.organizationId);
    const body = {
      id: prefixedId("smcp_audit"),
      organizationId: row.organizationId,
      executionId: row.id,
      planId: row.planId,
      actorId,
      provider: row.provider,
      capabilityId: row.capabilityId,
      action,
      outcome,
      createdAt: this.clock.iso(),
    };
    await this.store.appendAudit({ ...body, prevHash: prev, rowHash: auditHash(prev, body) });
  }

  private async auditPlaceholder(actor: Actor, action: string, outcome: string): Promise<void> {
    const prev = await this.store.headHash(actor.organizationId);
    const body = {
      id: prefixedId("smcp_audit"),
      organizationId: actor.organizationId,
      executionId: null,
      planId: null,
      actorId: actor.actorId,
      provider: null,
      capabilityId: null,
      action,
      outcome,
      createdAt: this.clock.iso(),
    };
    await this.store.appendAudit({ ...body, prevHash: prev, rowHash: auditHash(prev, body) });
  }

  private async alert(organizationId: string, kind: string, code: string): Promise<void> {
    const alert: AlertRecord = { id: prefixedId("smcp_alert"), organizationId, kind, code, createdAt: this.clock.iso() };
    await this.store.appendAlert(alert);
  }

  private require(actor: Actor, permission: string): void {
    const permissions = this.world.permissions.get(actor.actorId);
    if (!actor.organizationId) throw Errors.validation("tenant context missing");
    if (!permissions || !permissions.has(permission)) throw Errors.forbidden();
  }

  private rate(actor: Actor, capabilityId: string, provider: string, connectionId?: string | null): void {
    const keys = this.rateKeys(actor, capabilityId, provider, connectionId);
    if (keys.some((key) => key.includes("http") || key.includes("secret"))) throw Errors.validation("Unsafe rate-limit key");
    if (!this.limiter.take(keys, this.clock.now())) {
      this.metrics.rate_limit += 1;
      throw Errors.rateLimited("Rate limit exceeded");
    }
  }

  private async must(organizationId: string, id: string): Promise<ExecutionRecord> {
    const row = await this.store.get(organizationId, id);
    if (!row) throw Errors.notFound("Execution not found");
    return row;
  }

  private async reload(row: ExecutionRecord): Promise<ExecutionRecord> {
    return this.must(row.organizationId, row.id);
  }

  private healthOf(worker: WorkerIdentity): WorkerHealth {
    const existing = this.workers.get(worker.workerId);
    if (existing) return existing;
    const created: WorkerHealth = { workerId: worker.workerId, organizationId: worker.organizationId, heartbeatAt: null, active: 0, failed: 0, leaseExpired: 0 };
    this.workers.set(worker.workerId, created);
    return created;
  }

  private pushSample(samples: number[], value: number): void {
    samples.push(value);
    if (samples.length > 64) samples.shift();
  }
}

export function correlation(row: ExecutionRecord): Record<string, string | null> {
  return {
    requestId: row.requestId,
    planId: row.planId,
    stepId: row.stepId,
    executionId: row.id,
    organizationId: row.organizationId,
    capabilityId: row.capabilityId,
    provider: row.provider,
    connection: row.connectionId,
    verification: row.verificationState,
  };
}
