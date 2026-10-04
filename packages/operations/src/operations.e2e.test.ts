import { describe, expect, it } from "vitest";
import { EnvelopeCipher } from "@super-mcp/security";
import { LocalSecretKeyProvider } from "@super-mcp/security";
import { assertDeployedEnvironment, DEFAULT_OPERATIONS_CONFIG, resolveRuntimeEnvironment } from "./config.js";
import { ManualClock } from "./clock.js";
import { ControlPlane, correlation, InjectedCrash } from "./service.js";
import { CLAIM_SQL, MemoryControlStore } from "./store.js";
import type { EnvironmentName, ExecutionEffect, ExecutionRecord, SubmitInput } from "./types.js";
import { LiveWorld } from "./world.js";

class CountingEffect implements ExecutionEffect {
  calls = 0;
  mode: "ok" | "throw" | "unknown" | "unverified" | "session" = "ok";
  actual: number | null = null;
  async perform(): Promise<{ sent: boolean; verified: boolean; unknown: boolean; outputHash: string; actualCostMinor: number | null; sessionLost?: boolean }> {
    this.calls += 1;
    if (this.mode === "throw") throw new Error("transient");
    return {
      sent: true,
      verified: this.mode === "ok",
      unknown: this.mode === "unknown",
      outputHash: "out",
      actualCostMinor: this.actual,
      ...(this.mode === "session" ? { sessionLost: true } : {}),
    };
  }
}

function setup(partial: Partial<typeof DEFAULT_OPERATIONS_CONFIG> = {}, withKeys = false) {
  const environment = partial.environment ?? "test";
  const clock = new ManualClock();
  const store = new MemoryControlStore();
  const world = new LiveWorld();
  const effect = new CountingEffect();
  const keys = withKeys
    ? new LocalSecretKeyProvider({ kid: "k1", masterKeyBase64: EnvelopeCipher.generateMasterKey() })
    : undefined;
  const plane = new ControlPlane(
    store,
    world,
    effect,
    { ...DEFAULT_OPERATIONS_CONFIG, pollIntervalMs: 0, workerConcurrency: 1, ...partial, environment },
    clock,
    keys,
  );
  const org = "org-a";
  const actorId = "user-a";
  world.permissions.set(actorId, new Set(["operations.execute", "operations.read", "operations.recover"]));
  const actor = { actorId, organizationId: org };
  const worker = plane.createWorker({ workerId: "worker-a", organizationId: org });
  return { clock, store, world, effect, plane, org, actor, worker, environment, keys };
}

function input(environment: EnvironmentName, extra: Partial<SubmitInput> = {}): SubmitInput {
  return {
    capabilityId: "cap.read",
    provider: "fixture",
    operation: "read",
    targetKey: "target-1",
    targetBinding: "binding-1",
    resourceEnvironment: environment,
    mutation: false,
    idempotent: true,
    highRisk: false,
    resources: [],
    clientKey: "client-1",
    planId: "plan-1",
    stepId: "step-1",
    requestId: "req-1",
    capabilityHash: "hash-1",
    planHash: "plan-hash-1",
    ...extra,
  };
}

async function queue(ctx: ReturnType<typeof setup>, extra: Partial<SubmitInput> = {}): Promise<ExecutionRecord> {
  return ctx.plane.submit(ctx.actor, input(ctx.environment, extra));
}

describe("Phase 22 durable control plane", () => {
  it("returns QUEUED and does not pretend the work finished", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    expect(row.state).toBe("QUEUED");
    expect(ctx.effect.calls).toBe(0);
  });

  it("returns the existing execution for a duplicate request", async () => {
    const ctx = setup();
    const first = await queue(ctx);
    const second = await queue(ctx);
    expect(second.id).toBe(first.id);
    expect(ctx.effect.calls).toBe(0);
  });

  it("scopes idempotency by organization, capability, target, and operation", async () => {
    const ctx = setup();
    const first = await queue(ctx);
    const otherCapability = await queue(ctx, { capabilityId: "cap.other", clientKey: "client-1" });
    const otherTarget = await queue(ctx, { targetKey: "target-2", clientKey: "client-1" });
    const otherOperation = await queue(ctx, { operation: "other", clientKey: "client-1" });
    ctx.world.permissions.set("user-b", new Set(["operations.execute", "operations.read", "operations.recover"]));
    const otherOrg = await ctx.plane.submit({ actorId: "user-b", organizationId: "org-b" }, input("test"));
    expect(new Set([first.id, otherCapability.id, otherTarget.id, otherOperation.id, otherOrg.id]).size).toBe(5);
  });

  it("lets an idempotency key expire", async () => {
    const ctx = setup({ idempotencyRetentionMs: 1_000 });
    const first = await queue(ctx);
    ctx.clock.advance(1_001);
    const second = await queue(ctx);
    expect(second.id).not.toBe(first.id);
  });

  it("lets exactly one of two workers claim a job", async () => {
    const ctx = setup();
    await queue(ctx);
    const other = ctx.plane.createWorker({ workerId: "worker-b", organizationId: ctx.org });
    const [first, second] = await Promise.all([ctx.plane.claim(ctx.worker), ctx.plane.claim(other)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
  });

  it("does not poll again inside the interval", async () => {
    const ctx = setup({ pollIntervalMs: 1_000 });
    await queue(ctx);
    await queue(ctx, { clientKey: "client-2" });
    expect(await ctx.plane.claim(ctx.worker)).toBeTruthy();
    expect(await ctx.plane.claim(ctx.worker)).toBeUndefined();
    ctx.clock.advance(1_000);
    expect(await ctx.plane.claim(ctx.worker)).toBeTruthy();
  });

  it("keeps a heartbeat lease from being stolen", async () => {
    const ctx = setup({ leaseMs: 5_000, heartbeatMs: 1_000 });
    const row = await queue(ctx);
    const claimed = await ctx.plane.claim(ctx.worker);
    ctx.clock.advance(4_000);
    await ctx.plane.heartbeat(ctx.worker, row.id, claimed!.fencingToken);
    ctx.clock.advance(4_000);
    const other = ctx.plane.createWorker({ workerId: "worker-b", organizationId: ctx.org });
    expect(await ctx.plane.claim(other)).toBeUndefined();
  });

  it("fences a worker after its lease expires", async () => {
    const ctx = setup({ leaseMs: 1_000, heartbeatMs: 200 });
    const row = await queue(ctx);
    const claimed = await ctx.plane.claim(ctx.worker);
    ctx.clock.advance(1_001);
    const other = ctx.plane.createWorker({ workerId: "worker-b", organizationId: ctx.org });
    const stolen = await ctx.plane.claim(other);
    expect(stolen?.fencingToken).toBeGreaterThan(claimed!.fencingToken);
    await expect(ctx.plane.heartbeat(ctx.worker, row.id, claimed!.fencingToken)).rejects.toMatchObject({ code: "LEASE_FENCED" });
    await expect(ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken)).rejects.toMatchObject({ code: "LEASE_FENCED" });
  });

  it("rejects a completed execution moving back to RUNNING", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    await ctx.plane.tick(ctx.worker);
    await expect(ctx.store.operatorTransition({ organizationId: ctx.org, id: row.id, to: "RUNNING" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("retries a read that crashed before the provider call", async () => {
    const ctx = setup({ leaseMs: 1_000, heartbeatMs: 200 });
    const row = await queue(ctx, { crashPoint: "before_send" });
    const claimed = await ctx.plane.claim(ctx.worker);
    await expect(ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken)).rejects.toBeInstanceOf(InjectedCrash);
    expect(ctx.effect.calls).toBe(0);
    ctx.clock.advance(1_001);
    const again = await ctx.plane.claim(ctx.worker);
    const done = await ctx.plane.execute(ctx.worker, row.id, again!.fencingToken);
    expect(ctx.effect.calls).toBe(1);
    expect(done.state).toBe("COMPLETED");
  });

  it("does not retry a mutation that crashed after the provider call", async () => {
    const ctx = setup({ leaseMs: 1_000, heartbeatMs: 200 });
    const row = await queue(ctx, { mutation: true, crashPoint: "after_send", idempotent: false });
    const claimed = await ctx.plane.claim(ctx.worker);
    await expect(ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken)).rejects.toBeInstanceOf(InjectedCrash);
    expect((await ctx.store.get(ctx.org, row.id))?.state).toBe("UNKNOWN");
    ctx.clock.advance(1_001);
    expect(await ctx.plane.claim(ctx.worker)).toBeUndefined();
    expect(ctx.effect.calls).toBe(1);
  });

  it("resumes verification without calling the provider again", async () => {
    const ctx = setup({ leaseMs: 1_000, heartbeatMs: 200 });
    const row = await queue(ctx, { crashPoint: "during_verify" });
    const claimed = await ctx.plane.claim(ctx.worker);
    await expect(ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken)).rejects.toBeInstanceOf(InjectedCrash);
    ctx.clock.advance(1_001);
    const again = await ctx.plane.claim(ctx.worker);
    const done = await ctx.plane.execute(ctx.worker, row.id, again!.fencingToken);
    expect(ctx.effect.calls).toBe(1);
    expect(done.state).toBe("COMPLETED");
  });

  it("retries an idempotent read after a transient provider error", async () => {
    const ctx = setup();
    ctx.effect.mode = "throw";
    await queue(ctx);
    const first = await ctx.plane.tick(ctx.worker);
    expect(first?.state).toBe("RETRY_WAIT");
    ctx.effect.mode = "ok";
    ctx.clock.advance(1_000);
    const done = await ctx.plane.tick(ctx.worker);
    expect(done?.state).toBe("COMPLETED");
    expect(ctx.effect.calls).toBe(2);
  });

  it("marks a thrown mutation UNKNOWN instead of retrying it", async () => {
    const ctx = setup();
    ctx.effect.mode = "throw";
    const row = await queue(ctx, { mutation: true, idempotent: false });
    const failed = await ctx.plane.tick(ctx.worker);
    expect(failed?.state).toBe("UNKNOWN");
    expect(await ctx.plane.claim(ctx.worker)).toBeUndefined();
    expect(ctx.effect.calls).toBe(1);
    expect(row.providerSent).toBe(false);
  });

  it("dead-letters a read that exhausts its retry budget", async () => {
    const ctx = setup({ maxAttempts: 2 });
    ctx.effect.mode = "throw";
    await queue(ctx);
    await ctx.plane.tick(ctx.worker);
    ctx.clock.advance(1_000);
    const dead = await ctx.plane.tick(ctx.worker);
    expect(dead?.state).toBe("DEAD_LETTER");
    const audit = await ctx.store.listAudit(ctx.org);
    expect(audit.some((entry) => entry.action === "dead_letter")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("sk-live");
  });

  it("blocks a mutation when approval expires while queued", async () => {
    const ctx = setup();
    ctx.world.approvals.set("ap-1", { hash: "hash", expiresAt: ctx.clock.now() + 500, state: "APPROVED" });
    const row = await queue(ctx, { mutation: true, highRisk: true, approvalId: "ap-1", approvalHash: "hash" });
    ctx.clock.advance(501);
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("APPROVAL_REQUIRED");
    expect(blocked.state).toBe("FAILED");
    expect(ctx.effect.calls).toBe(0);
    expect(ctx.plane.metrics.approval_expired).toBe(1);
  });

  it("revalidates policy before the provider call", async () => {
    const ctx = setup();
    const row = await queue(ctx, { mutation: true });
    ctx.world.deniedCapabilities.add("cap.read");
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("POLICY_BLOCKED");
    expect(ctx.effect.calls).toBe(0);
  });

  it("revalidates authorization before the provider call", async () => {
    const ctx = setup();
    const row = await queue(ctx, { mutation: true });
    ctx.world.permissions.get(ctx.actor.actorId)?.delete("operations.execute");
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("FORBIDDEN");
    expect(ctx.effect.calls).toBe(0);
  });

  it("rejects a stale plan hash", async () => {
    const ctx = setup();
    const row = await queue(ctx, { mutation: true });
    ctx.world.planHashes.set("plan-1", "changed");
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("PLAN_STALE");
    expect(ctx.effect.calls).toBe(0);
  });

  it("rejects capability drift", async () => {
    const ctx = setup();
    const row = await queue(ctx, { mutation: true });
    ctx.world.capabilityHashes.set("cap.read", "changed");
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("CAPABILITY_STALE");
    expect(ctx.effect.calls).toBe(0);
  });

  it("keeps the approved target when the binding changes", async () => {
    const ctx = setup();
    const row = await queue(ctx, { mutation: true, targetBinding: "exact-site" });
    ctx.world.targets.set("target-1", "latest");
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.targetBinding).toBe("exact-site");
    expect(blocked.lastErrorCode).toBe("CONFLICT");
    expect(ctx.effect.calls).toBe(0);
  });

  it("blocks a new plan when the organization queue is full", async () => {
    const ctx = setup({ maxQueued: 1 });
    await queue(ctx);
    await expect(queue(ctx, { clientKey: "client-2", planId: "plan-2" })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    await expect(queue(ctx, { clientKey: "client-3", provider: "mcp", capabilityId: "mcp.tool" })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    await expect(queue(ctx, { clientKey: "client-4", provider: "browser" })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  it("blocks a queued job when concurrent quota drops", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    ctx.world.orgQuota.concurrent = 0;
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("QUOTA_EXCEEDED");
    expect(ctx.effect.calls).toBe(0);
  });

  it("enforces media and deployment quotas without raising the system ceiling", async () => {
    const ctx = setup({ maxMedia: 1, maxDeployment: 1, maxQueued: 8 });
    ctx.world.orgQuota.media = 100;
    await queue(ctx, { provider: "media", capabilityId: "media.generate", clientKey: "m1" });
    await expect(queue(ctx, { provider: "media", capabilityId: "media.generate", clientKey: "m2" })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    await queue(ctx, { provider: "deployment", capabilityId: "deployment.apply", clientKey: "d1" });
    await expect(queue(ctx, { provider: "deployment", capabilityId: "deployment.apply", clientKey: "d2" })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  it("bounds bursts and does not bank an unlimited refill", async () => {
    const ctx = setup({ burst: 3, rateLimit: 10, rateWindowMs: 1_000 });
    await queue(ctx, { clientKey: "a" });
    await queue(ctx, { clientKey: "b" });
    await queue(ctx, { clientKey: "c" });
    await expect(queue(ctx, { clientKey: "d" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    ctx.clock.advance(60_000);
    await queue(ctx, { clientKey: "e" });
    await queue(ctx, { clientKey: "f" });
    await queue(ctx, { clientKey: "g" });
    await expect(queue(ctx, { clientKey: "h" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(ctx.plane.metrics.rate_limit).toBeGreaterThan(0);
  });

  it("uses internal ids as rate-limit keys", async () => {
    const ctx = setup();
    const keys = ctx.plane.rateKeys(ctx.actor, "cap.read", "fixture", "conn-1");
    expect(keys.join(" ")).not.toMatch(/http|secret|plan-1|sk-/);
    expect(keys).toContain("org:org-a");
    expect(keys).toContain("actor:user-a");
  });

  it("refuses recovery without the recover permission", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    ctx.world.permissions.set("viewer", new Set(["operations.read"]));
    await expect(ctx.plane.recover({ actorId: "viewer", organizationId: ctx.org }, row.id, "cancel", "operator cancel")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(ctx.effect.calls).toBe(0);
  });

  it("reconciles without calling the provider", async () => {
    const ctx = setup();
    ctx.effect.mode = "unknown";
    const row = await queue(ctx, { mutation: true, provider: "wordpress", idempotent: false });
    await ctx.plane.tick(ctx.worker);
    const reconciled = await ctx.plane.recover(ctx.actor, row.id, "reconcile", "compare via api");
    expect(reconciled.state).toBe("RECOVERY_REQUIRED");
    expect(ctx.effect.calls).toBe(1);
  });

  it("resolves a recovery without marking it successful", async () => {
    const ctx = setup();
    ctx.effect.mode = "unknown";
    const row = await queue(ctx, { mutation: true, idempotent: false });
    await ctx.plane.tick(ctx.worker);
    const resolved = await ctx.plane.recover(ctx.actor, row.id, "resolve", "operator closed");
    expect(resolved.state).toBe("CANCELED");
    expect(resolved.state).not.toBe("COMPLETED");
    expect(ctx.effect.calls).toBe(1);
  });

  it("refuses a safe retry after a mutation was sent", async () => {
    const ctx = setup();
    ctx.effect.mode = "unknown";
    const row = await queue(ctx, { mutation: true, idempotent: false });
    await ctx.plane.tick(ctx.worker);
    await expect(ctx.plane.recover(ctx.actor, row.id, "retry-safe", "try again")).rejects.toMatchObject({ code: "RECOVERY_REQUIRED" });
  });

  it("cancels a queued execution", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    const canceled = await ctx.plane.recover(ctx.actor, row.id, "cancel", "operator cancel");
    expect(canceled.state).toBe("CANCELED");
  });

  it("requires a non-secret recovery reason", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    await expect(ctx.plane.recover(ctx.actor, row.id, "cancel", "")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(ctx.plane.recover(ctx.actor, row.id, "cancel", "sk-live-secret")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("rate-limits administrative recovery", async () => {
    const ctx = setup({ burst: 1, rateLimit: 1 });
    const row = await queue(ctx);
    await expect(ctx.plane.recover(ctx.actor, row.id, "cancel", "operator cancel")).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("detects a tampered audit record", async () => {
    const ctx = setup();
    await queue(ctx);
    expect(await ctx.plane.verifyAudit(ctx.org)).toBe(true);
    ctx.store.audit[0]!.action = "tampered";
    expect(await ctx.plane.verifyAudit(ctx.org)).toBe(false);
  });

  it("searches audit without leaking a secret value", async () => {
    const ctx = setup();
    await queue(ctx);
    await ctx.plane.noteSecretAccess({
      actorId: ctx.actor.actorId,
      organizationId: ctx.org,
      connectionId: "conn-1",
      purpose: "vault-read",
      secret: "sk-live-secret",
    });
    const rows = await ctx.plane.searchAudit(ctx.actor, { capabilityId: "cap.read" });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(await ctx.store.listAudit(ctx.org))).not.toContain("sk-live-secret");
  });

  it("rotates keys and refuses a revoked key", () => {
    const provider = new LocalSecretKeyProvider({ kid: "k1", masterKeyBase64: EnvelopeCipher.generateMasterKey() });
    const first = provider.encrypt("one", "org-a");
    expect(provider.decrypt(first, "org-a")).toBe("one");
    provider.rotate({ kid: "k2", masterKeyBase64: EnvelopeCipher.generateMasterKey() });
    const second = provider.encrypt("two", "org-a");
    expect(second.kid).toBe("k2");
    expect(provider.decrypt(first, "org-a")).toBe("one");
    provider.revoke("k1");
    expect(() => provider.decrypt(first, "org-a")).toThrow(/revoked/);
    expect(provider.decrypt(second, "org-a")).toBe("two");
  });

  it("restores one tenant without exposing the other", async () => {
    const ctx = setup({}, true);
    const alpha = await queue(ctx, { clientKey: "alpha" });
    ctx.world.permissions.set("user-b", new Set(["operations.execute", "operations.read", "operations.recover"]));
    const beta = await ctx.plane.submit({ actorId: "user-b", organizationId: "org-b" }, input("test", { clientKey: "beta", planId: "plan-b" }));
    const started = Date.now();
    const snap = await ctx.plane.snapshot(ctx.org);
    await ctx.store.replaceOrganization({ organizationId: ctx.org, executions: [], audit: [], usage: [] });
    expect(await ctx.store.get(ctx.org, alpha.id)).toBeUndefined();
    expect(await ctx.store.get("org-b", beta.id)).toBeTruthy();
    await ctx.plane.restore(ctx.org, snap);
    const elapsed = Date.now() - started;
    console.info(`[phase22-restore] logicalRtoMs=${elapsed}`);
    expect(elapsed).toBeLessThan(2_000);
    expect((await ctx.store.get(ctx.org, alpha.id))?.state).toBe("QUEUED");
    expect(await ctx.plane.verifyAudit(ctx.org)).toBe(true);
    expect(await ctx.store.get("org-b", beta.id)).toBeTruthy();
    await expect(ctx.plane.restore("org-b", snap)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("stays ready when optional providers are missing", () => {
    const ctx = setup();
    const ready = ctx.plane.health({ database: true, queue: true, secretProvider: true, optionalProvidersMissing: true });
    expect(ready.readiness).toBe("ready");
    expect(ready.liveness).toBe("ok");
    const down = ctx.plane.health({ database: false, queue: true, secretProvider: true, optionalProvidersMissing: false });
    expect(down.readiness).toBe("unavailable");
    expect(down.state).toBe("UNAVAILABLE");
  });

  it("names staging and production only through SUPER_MCP_ENVIRONMENT", () => {
    expect(resolveRuntimeEnvironment({})).toBe("development");
    expect(resolveRuntimeEnvironment({ SUPER_MCP_ENVIRONMENT: "production" })).toBe("production");
    expect(resolveRuntimeEnvironment({ SUPER_MCP_ENVIRONMENT: "staging" })).toBe("staging");
    expect(() => resolveRuntimeEnvironment({ SUPER_MCP_ENVIRONMENT: "api.example.com" })).toThrow(/SUPER_MCP_ENVIRONMENT/);
    expect(assertDeployedEnvironment({ SUPER_MCP_ENVIRONMENT: "production" })).toBe("production");
    expect(() => assertDeployedEnvironment({})).toThrow(/deployed process/);
  });

  it("rejects unsafe configuration and security-disabling flags", () => {
    const ctx = setup();
    expect(() => new ControlPlane(ctx.store, ctx.world, ctx.effect, { ...DEFAULT_OPERATIONS_CONFIG, heartbeatMs: 30_000, leaseMs: 30_000 }, ctx.clock)).toThrow(/Heartbeat/);
    expect(() => new ControlPlane(ctx.store, ctx.world, ctx.effect, { ...DEFAULT_OPERATIONS_CONFIG, flags: { disableRls: true } }, ctx.clock)).toThrow(/disableRls/);
  });

  it("purges finished history and keeps recovery records", async () => {
    const ctx = setup({ executionRetentionMs: 500, auditRetentionMs: 86_400_000 });
    const done = await queue(ctx, { clientKey: "done" });
    await ctx.plane.tick(ctx.worker);
    ctx.effect.mode = "unknown";
    const recovery = await queue(ctx, { clientKey: "recovery", mutation: true, idempotent: false });
    await ctx.plane.tick(ctx.worker);
    ctx.clock.advance(600);
    const purged = await ctx.plane.purge(ctx.actor);
    expect(purged.executions).toBe(1);
    expect(await ctx.store.get(ctx.org, done.id)).toBeUndefined();
    expect((await ctx.store.get(ctx.org, recovery.id))?.state).toBe("UNKNOWN");
    const audit = await ctx.store.listAudit(ctx.org);
    expect(audit.some((entry) => entry.action === "purged")).toBe(true);
  });

  it("keeps estimated cost distinct from actual and unknown cost", async () => {
    const ctx = setup();
    ctx.effect.actual = 4;
    const row = await queue(ctx, { estimatedCostMinor: 9 });
    const done = await ctx.plane.tick(ctx.worker);
    const usage = await ctx.store.listUsage(ctx.org);
    expect(usage[0]?.estimatedCost).toBe(9);
    expect(usage[0]?.actualCost).toBe(4);
    expect(done?.id).toBe(row.id);
    const ctxUnknown = setup();
    ctxUnknown.effect.actual = null;
    await queue(ctxUnknown, { estimatedCostMinor: 9, clientKey: "unknown-cost" });
    await ctxUnknown.plane.tick(ctxUnknown.worker);
    const unknown = (await ctxUnknown.store.listUsage(ctxUnknown.org))[0];
    expect(unknown?.estimatedCost).toBe(9);
    expect(unknown?.actualCost).toBeNull();
  });

  it("correlates execution fields without putting plan ids on metrics", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    await ctx.plane.tick(ctx.worker);
    expect(correlation(row)).toMatchObject({
      requestId: "req-1",
      planId: "plan-1",
      stepId: "step-1",
      executionId: row.id,
      organizationId: ctx.org,
      capabilityId: "cap.read",
      provider: "fixture",
    });
    expect(JSON.stringify(ctx.plane.metrics)).not.toContain("plan-1");
    expect(ctx.plane.metrics.execution_completed_total).toBe(1);
    expect(ctx.plane.workers.get(ctx.worker.workerId)?.heartbeatAt).toBeTruthy();
  });

  it("requires an exact approved target in production", async () => {
    const ctx = setup({ environment: "production" });
    await expect(queue(ctx, { mutation: true, targetBinding: "latest" })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    ctx.world.approvals.set("ap", { hash: "h", expiresAt: ctx.clock.now() + 10_000, state: "APPROVED" });
    await expect(queue(ctx, { mutation: true, targetBinding: "latest", approvalId: "ap", approvalHash: "h" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("does not treat a staging process as production", async () => {
    const ctx = setup({ environment: "staging" });
    await expect(queue(ctx, { resourceEnvironment: "production", productionResource: true })).rejects.toMatchObject({ code: "CONFLICT" });
    const row = await queue(ctx, { resourceEnvironment: "staging" });
    expect(row.environment).toBe("staging");
  });

  it("blocks a high-risk mutation that has no approval", async () => {
    const ctx = setup();
    const row = await queue(ctx, { mutation: true, highRisk: true, provider: "meta", operation: "budget" });
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("APPROVAL_REQUIRED");
    expect(ctx.effect.calls).toBe(0);
    expect("rollback" in ctx.plane).toBe(false);
  });

  it("serializes high-risk mutations and can wait on low-risk ones", async () => {
    const ctx = setup({ lockMs: 5_000, leaseMs: 30_000, heartbeatMs: 1_000 });
    ctx.world.approvals.set("ap", { hash: "h", expiresAt: ctx.clock.now() + 60_000, state: "APPROVED" });
    const first = await queue(ctx, {
      clientKey: "first",
      mutation: true,
      highRisk: true,
      crashPoint: "before_send",
      resources: [{ type: "site", id: "1" }],
      lockMode: "WAIT",
      approvalId: "ap",
      approvalHash: "h",
    });
    const claimed = await ctx.plane.claim(ctx.worker);
    await expect(ctx.plane.execute(ctx.worker, first.id, claimed!.fencingToken)).rejects.toBeInstanceOf(InjectedCrash);
    const second = await queue(ctx, {
      clientKey: "second",
      mutation: true,
      highRisk: true,
      resources: [{ type: "site", id: "1" }],
      lockMode: "WAIT",
      approvalId: "ap",
      approvalHash: "h",
    });
    const other = ctx.plane.createWorker({ workerId: "worker-b", organizationId: ctx.org });
    const secondClaim = await ctx.plane.claim(other);
    const conflicted = await ctx.plane.execute(other, second.id, secondClaim!.fencingToken);
    expect(conflicted.lastErrorCode).toBe("CONFLICT");
    expect(ctx.effect.calls).toBe(0);
  });

  it("waits instead of failing when the lock mode is WAIT", async () => {
    const ctx = setup({ lockMs: 1_000, leaseMs: 30_000, heartbeatMs: 1_000 });
    const first = await queue(ctx, {
      clientKey: "first",
      mutation: true,
      crashPoint: "before_send",
      resources: [{ type: "site", id: "1" }],
    });
    const claimed = await ctx.plane.claim(ctx.worker);
    await expect(ctx.plane.execute(ctx.worker, first.id, claimed!.fencingToken)).rejects.toBeInstanceOf(InjectedCrash);
    const second = await queue(ctx, {
      clientKey: "second",
      mutation: true,
      lockMode: "WAIT",
      resources: [{ type: "site", id: "1" }],
    });
    const other = ctx.plane.createWorker({ workerId: "worker-b", organizationId: ctx.org });
    const secondClaim = await ctx.plane.claim(other);
    const waiting = await ctx.plane.execute(other, second.id, secondClaim!.fencingToken);
    expect(waiting.state).toBe("WAITING");
    expect(ctx.effect.calls).toBe(0);
  });

  it("runs independent reads and distinct resources together", async () => {
    const ctx = setup();
    const readA = await queue(ctx, { clientKey: "a", resources: [{ type: "site", id: "1" }] });
    const readB = await queue(ctx, { clientKey: "b", resources: [{ type: "site", id: "1" }] });
    await ctx.plane.tick(ctx.worker);
    await ctx.plane.tick(ctx.worker);
    expect((await ctx.store.get(ctx.org, readA.id))?.state).toBe("COMPLETED");
    expect((await ctx.store.get(ctx.org, readB.id))?.state).toBe("COMPLETED");
    const writeA = await queue(ctx, { clientKey: "c", mutation: true, resources: [{ type: "repo", id: "1" }] });
    const writeB = await queue(ctx, { clientKey: "d", mutation: true, resources: [{ type: "repo", id: "2" }] });
    await ctx.plane.tick(ctx.worker);
    await ctx.plane.tick(ctx.worker);
    expect((await ctx.store.get(ctx.org, writeA.id))?.state).toBe("COMPLETED");
    expect((await ctx.store.get(ctx.org, writeB.id))?.state).toBe("COMPLETED");
  });

  it("acquires multiple locks in sorted order and fences the expired owner", async () => {
    const ctx = setup({ lockMs: 1_000, leaseMs: 30_000, heartbeatMs: 1_000 });
    const first = await queue(ctx, {
      clientKey: "first",
      mutation: true,
      crashPoint: "before_send",
      resources: [{ type: "b", id: "2" }, { type: "a", id: "1" }],
    });
    const claimed = await ctx.plane.claim(ctx.worker);
    await expect(ctx.plane.execute(ctx.worker, first.id, claimed!.fencingToken)).rejects.toBeInstanceOf(InjectedCrash);
    expect(ctx.store.lockOrder.slice(0, 2)).toEqual(["a:1", "b:2"]);
    const held = (await ctx.store.get(ctx.org, first.id))?.heldLocks[0];
    const second = await queue(ctx, {
      clientKey: "second",
      mutation: true,
      lockMode: "WAIT",
      resources: [{ type: "a", id: "1" }],
    });
    const other = ctx.plane.createWorker({ workerId: "worker-b", organizationId: ctx.org });
    const waitingClaim = await ctx.plane.claim(other);
    await ctx.plane.execute(other, second.id, waitingClaim!.fencingToken);
    ctx.clock.advance(2_000);
    const resumed = await ctx.plane.claim(other);
    const done = await ctx.plane.execute(other, second.id, resumed!.fencingToken);
    expect(done.state).toBe("COMPLETED");
    expect(await ctx.store.releaseLock({
      organizationId: ctx.org,
      resourceType: held!.type,
      resourceId: held!.id,
      owner: ctx.worker.workerId,
      fencingToken: held!.fencingToken,
    })).toBe(false);
    await expect(ctx.plane.execute(ctx.worker, first.id, claimed!.fencingToken)).rejects.toMatchObject({ code: "LEASE_FENCED" });
    expect(ctx.effect.calls).toBe(1);
  });

  it("records a lost browser session without storing session secrets", async () => {
    const ctx = setup();
    ctx.effect.mode = "session";
    const row = await queue(ctx, { provider: "browser", mutation: true });
    const done = await ctx.plane.tick(ctx.worker);
    expect(done?.lastErrorCode).toBe("BROWSER_SESSION_LOST");
    expect(done?.state).toBe("RECOVERY_REQUIRED");
    expect(JSON.stringify(row)).not.toMatch(/cookie|storageState|sk-live/);
  });

  it("does not repeat a WordPress or media mutation after a crash", async () => {
    const wordpress = setup();
    wordpress.effect.mode = "unknown";
    await queue(wordpress, { provider: "wordpress", mutation: true, idempotent: false });
    await wordpress.plane.tick(wordpress.worker);
    expect(await wordpress.plane.tick(wordpress.worker)).toBeUndefined();
    expect(wordpress.effect.calls).toBe(1);

    const media = setup({ leaseMs: 1_000, heartbeatMs: 200 });
    const row = await queue(media, { provider: "media", mutation: true, idempotent: false, crashPoint: "after_send", estimatedCostMinor: 12 });
    const claimed = await media.plane.claim(media.worker);
    await expect(media.plane.execute(media.worker, row.id, claimed!.fencingToken)).rejects.toBeInstanceOf(InjectedCrash);
    const stored = await media.store.get(media.org, row.id);
    expect(stored?.state).toBe("UNKNOWN");
    expect(stored?.actualCostMinor).toBeNull();
    expect(stored?.estimatedCostMinor).toBe(12);
    expect(media.effect.calls).toBe(1);
  });

  it("opens a circuit instead of storming a failing provider", async () => {
    const ctx = setup({ circuitFailures: 3, maxAttempts: 6, circuitOpenMs: 60_000 });
    ctx.effect.mode = "throw";
    await queue(ctx);
    await ctx.plane.tick(ctx.worker);
    ctx.clock.advance(1_000);
    await ctx.plane.tick(ctx.worker);
    ctx.clock.advance(1_000);
    await ctx.plane.tick(ctx.worker);
    ctx.clock.advance(1_000);
    await ctx.plane.tick(ctx.worker);
    expect(ctx.effect.calls).toBe(3);
    expect(ctx.plane.metrics.rate_limit).toBeGreaterThan(0);
  });

  it("fails a database outage once", async () => {
    const ctx = setup();
    ctx.store.outage = true;
    await expect(queue(ctx)).rejects.toMatchObject({ code: "INTERNAL" });
    expect(ctx.store.insertAttempts).toBe(1);
  });

  it("does not claim or read another tenant", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    const outsider = ctx.plane.createWorker({ workerId: "worker-b", organizationId: "org-b" });
    expect(await ctx.plane.claim(outsider)).toBeUndefined();
    ctx.world.permissions.set("user-b", new Set(["operations.read"]));
    await expect(ctx.plane.status({ actorId: "user-b", organizationId: "org-b" }, row.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a missing tenant and a forged system worker", () => {
    const ctx = setup();
    expect(() => ctx.plane.createWorker({ workerId: "worker-a", organizationId: "" })).toThrow(/tenant context/);
    expect(() => ctx.plane.createWorker({ workerId: "SYSTEM_CONTEXT", organizationId: ctx.org, system: true })).toThrow(/SYSTEM_CONTEXT/);
  });

  it("still revalidates approval for a system worker", async () => {
    const ctx = setup();
    ctx.world.approvals.set("ap", { hash: "h", expiresAt: ctx.clock.now() + 100, state: "APPROVED" });
    const row = await queue(ctx, { mutation: true, highRisk: true, approvalId: "ap", approvalHash: "h" });
    ctx.clock.advance(200);
    const system = ctx.plane.createSystemWorker(ctx.org);
    const claimed = await ctx.plane.claim(system);
    const blocked = await ctx.plane.execute(system, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("APPROVAL_REQUIRED");
    expect(ctx.effect.calls).toBe(0);
  });

  it("does not complete when verification fails", async () => {
    const ctx = setup();
    ctx.effect.mode = "unverified";
    await queue(ctx);
    const result = await ctx.plane.tick(ctx.worker);
    expect(result?.state).not.toBe("COMPLETED");
    expect(ctx.plane.metrics.verification_failure).toBe(1);
  });

  it("survives a new worker process on the same store", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    const restarted = new ControlPlane(ctx.store, ctx.world, ctx.effect, { ...DEFAULT_OPERATIONS_CONFIG, environment: "test", pollIntervalMs: 0, workerConcurrency: 1 }, ctx.clock);
    const worker = restarted.createWorker({ workerId: "worker-new", organizationId: ctx.org });
    const done = await restarted.tick(worker);
    expect(done?.id).toBe(row.id);
    expect(done?.state).toBe("COMPLETED");
  });

  it("rejects a second delivery after completion", async () => {
    const ctx = setup();
    const row = await queue(ctx);
    const claimed = await ctx.plane.claim(ctx.worker);
    const done = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(done.state).toBe("COMPLETED");
    await expect(ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken)).rejects.toMatchObject({ code: "LEASE_FENCED" });
    expect(ctx.effect.calls).toBe(1);
  });

  it("alerts without a secret payload and keeps the claim query locked", async () => {
    const ctx = setup({ queueBacklogAlert: 1 });
    await queue(ctx);
    const alerts = await ctx.store.listAlerts(ctx.org);
    expect(alerts[0]?.kind).toBe("queue_backlog");
    expect(JSON.stringify(alerts)).not.toMatch(/sk-live|password|cookie/);
    expect(CLAIM_SQL).toContain("FOR UPDATE SKIP LOCKED");
    expect(CLAIM_SQL).toContain("organization_id");
  });

  it("blocks the next execution when cumulative cost exceeds the cap", async () => {
    const ctx = setup({ maxEstimatedCostMinor: 5 });
    ctx.effect.actual = 4;
    await queue(ctx, { estimatedCostMinor: 4, clientKey: "cost-1" });
    await ctx.plane.tick(ctx.worker);
    await expect(queue(ctx, { estimatedCostMinor: 2, clientKey: "cost-2" })).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  it("blocks when storage quota is exhausted", async () => {
    const ctx = setup({ maxStorage: 1 });
    ctx.world.storageUnits = 2;
    await expect(queue(ctx)).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
  });

  it("rechecks a revoked connection and a changed approval hash", async () => {
    const ctx = setup();
    ctx.world.connections.set("conn-1", { state: "ACTIVE" });
    ctx.world.approvals.set("ap", { hash: "h1", expiresAt: ctx.clock.now() + 10_000, state: "APPROVED" });
    const row = await queue(ctx, { mutation: true, connectionId: "conn-1", approvalId: "ap", approvalHash: "h1" });
    ctx.world.connections.set("conn-1", { state: "REVOKED" });
    const claimed = await ctx.plane.claim(ctx.worker);
    const blocked = await ctx.plane.execute(ctx.worker, row.id, claimed!.fencingToken);
    expect(blocked.lastErrorCode).toBe("REAUTH_REQUIRED");
    const ctxHash = setup();
    ctxHash.world.approvals.set("ap", { hash: "h1", expiresAt: ctxHash.clock.now() + 10_000, state: "APPROVED" });
    const approved = await queue(ctxHash, { mutation: true, approvalId: "ap", approvalHash: "h1" });
    ctxHash.world.approvals.set("ap", { hash: "h2", expiresAt: ctxHash.clock.now() + 10_000, state: "APPROVED" });
    const claim = await ctxHash.plane.claim(ctxHash.worker);
    const stale = await ctxHash.plane.execute(ctxHash.worker, approved.id, claim!.fencingToken);
    expect(stale.lastErrorCode).toBe("CONFLICT");
    expect(ctxHash.effect.calls).toBe(0);
  });

  it("runs a bounded in-process worker load without duplicate effects", async () => {
    const ctx = setup({ maxQueued: 40, maxConcurrent: 8, maxStorage: 100, burst: 40, rateLimit: 40 });
    const workers = [1, 2, 3, 4].map((id) => ctx.plane.createWorker({ workerId: `worker-${id}`, organizationId: ctx.org }));
    for (let index = 0; index < 30; index += 1) {
      await queue(ctx, { clientKey: `load-${index}`, planId: `plan-${index}` });
    }
    const started = Date.now();
    const seen = new Set<string>();
    for (let turn = 0; turn < 40 && seen.size < 30; turn += 1) {
      for (const worker of workers) {
        const row = await ctx.plane.tick(worker);
        if (row?.state === "COMPLETED") seen.add(row.id);
      }
    }
    const elapsed = Date.now() - started;
    console.info(`[phase22-load] jobs=30 workers=4 elapsedMs=${elapsed} completed=${seen.size} calls=${ctx.effect.calls}`);
    expect(seen.size).toBe(30);
    expect(ctx.effect.calls).toBe(30);
    expect(elapsed).toBeLessThan(5_000);
  });
});
