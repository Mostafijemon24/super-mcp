import { EventEmitter } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { productionClock, SystemClock, type Clock } from "./clock.js";
import { DEFAULT_OPERATIONS_CONFIG } from "./config.js";
import { ManualClock } from "./clock.js";
import { ControlPlane } from "./service.js";
import { MemoryControlStore } from "./store.js";
import type { ExecutionEffect, ExecutionRecord, SubmitInput } from "./types.js";
import { LiveWorld } from "./world.js";
import { loadWorkerConfig } from "./worker-config.js";
import { bindWorkerSignals, WorkerRuntime } from "./worker.js";

class Effect implements ExecutionEffect {
  calls = 0;
  organizations: string[] = [];
  failTimes = 0;
  async perform(record: ExecutionRecord) {
    this.calls += 1;
    this.organizations.push(record.organizationId);
    if (this.calls <= this.failTimes) throw new Error("transient");
    return { sent: true, verified: true, unknown: false, outputHash: "out" };
  }
}

function harness(options: { orgs?: string[]; concurrency?: number; maxAttempts?: number; leaseMs?: number } = {}) {
  const clock = new ManualClock();
  const store = new MemoryControlStore();
  const world = new LiveWorld();
  const effect = new Effect();
  const org = options.orgs?.[0] ?? "org-from-job";
  const actorId = "user-from-job";
  world.permissions.set(actorId, new Set(["operations.execute", "operations.read"]));
  const plane = new ControlPlane(
    store,
    world,
    effect,
    {
      ...DEFAULT_OPERATIONS_CONFIG,
      environment: "test",
      pollIntervalMs: 0,
      workerConcurrency: options.concurrency ?? 1,
      maxAttempts: options.maxAttempts ?? 3,
      leaseMs: options.leaseMs ?? 1_000,
      heartbeatMs: 200,
    },
    clock,
  );
  const knownOrgs = options.orgs ?? [org];
  const runtime = new WorkerRuntime({
    plane,
    clock,
    workerId: "worker-1",
    pollIntervalMs: 0,
    concurrency: options.concurrency ?? 1,
    discoverOrganization: async () => discover(store, knownOrgs, clock),
  });
  const actor = { actorId, organizationId: org };
  return { clock, store, world, effect, plane, runtime, actor, org, knownOrgs };
}

async function discover(store: MemoryControlStore, orgs: readonly string[], clock: Clock): Promise<string | undefined> {
  const now = clock.now();
  const rows: ExecutionRecord[] = [];
  for (const organizationId of orgs) rows.push(...await store.list(organizationId));
  const next = rows
    .filter((row) => {
      const due = !row.notBefore || Date.parse(row.notBefore) <= now;
      if (["QUEUED", "WAITING", "RETRY_WAIT"].includes(row.state) && due) return true;
      return ["CLAIMED", "RUNNING", "VERIFYING"].includes(row.state) && !!row.leaseExpiresAt && Date.parse(row.leaseExpiresAt) <= now;
    })
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id))[0];
  return next?.organizationId;
}

function input(extra: Partial<SubmitInput> = {}): SubmitInput {
  return {
    capabilityId: "cap.read",
    provider: "fixture",
    operation: "read",
    targetKey: "target-1",
    targetBinding: "binding-1",
    resourceEnvironment: "test",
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

describe("production worker runtime", () => {
  it("starts and stops without a hardcoded organization", async () => {
    const ctx = harness();
    const pending = ctx.runtime.run();
    await Promise.resolve();
    expect(ctx.runtime.health().alive).toBe(true);
    expect(ctx.runtime.health().workerId).toBe("worker-1");
    ctx.runtime.stop();
    await pending;
    expect(ctx.runtime.health().alive).toBe(false);
  });

  it("uses the organization stored on the execution", async () => {
    const ctx = harness({ orgs: ["org-a", "org-b"] });
    ctx.world.permissions.set("user-b", new Set(["operations.execute"]));
    await ctx.plane.submit({ actorId: "user-b", organizationId: "org-b" }, input({ clientKey: "b" }));
    await ctx.runtime.step();
    expect(ctx.effect.organizations).toEqual(["org-b"]);
    expect((await ctx.store.list("org-b"))[0]?.state).toBe("COMPLETED");
    expect(await ctx.store.list("org-a")).toEqual([]);
  });

  it("claims, heartbeats, and completes one job", async () => {
    const ctx = harness();
    const row = await ctx.plane.submit(ctx.actor, input());
    await ctx.runtime.step();
    const stored = await ctx.store.get(ctx.org, row.id);
    expect(stored?.state).toBe("COMPLETED");
    expect(stored?.leaseOwner).toBeNull();
    expect(ctx.runtime.health().claims).toBe(1);
    expect(ctx.runtime.health().lastHeartbeatAt).toBeTruthy();
    expect(ctx.effect.calls).toBe(1);
  });

  it("lets one of two workers claim a job", async () => {
    const ctx = harness();
    await ctx.plane.submit(ctx.actor, input());
    const second = new WorkerRuntime({
      plane: ctx.plane,
      clock: ctx.clock,
      workerId: "worker-2",
      pollIntervalMs: 0,
      concurrency: 1,
      discoverOrganization: async () => discover(ctx.store, ctx.knownOrgs, ctx.clock),
    });
    await Promise.all([ctx.runtime.step(), second.step()]);
    expect(ctx.effect.calls).toBe(1);
  });

  it("fences a worker after its lease expires", async () => {
    const ctx = harness({ leaseMs: 1_000 });
    const row = await ctx.plane.submit(ctx.actor, input());
    const claimed = await ctx.plane.claim(ctx.plane.createWorker({ workerId: "worker-1", organizationId: ctx.org }));
    ctx.clock.advance(1_001);
    const other = new WorkerRuntime({
      plane: ctx.plane,
      clock: ctx.clock,
      workerId: "worker-2",
      pollIntervalMs: 0,
      concurrency: 1,
      discoverOrganization: async () => discover(ctx.store, ctx.knownOrgs, ctx.clock),
    });
    await other.step();
    await expect(ctx.plane.heartbeat(
      ctx.plane.createWorker({ workerId: "worker-1", organizationId: ctx.org }),
      row.id,
      claimed!.fencingToken,
    )).rejects.toMatchObject({ code: "LEASE_FENCED" });
    expect((await ctx.store.get(ctx.org, row.id))?.state).toBe("COMPLETED");
    expect(ctx.effect.calls).toBe(1);
  });

  it("retries a failed read and then dead-letters when attempts are exhausted", async () => {
    const retry = harness();
    retry.effect.failTimes = 1;
    const row = await retry.plane.submit(retry.actor, input());
    await retry.runtime.step();
    expect((await retry.store.get(retry.org, row.id))?.state).toBe("RETRY_WAIT");
    retry.clock.advance(60_000);
    await retry.runtime.step();
    expect((await retry.store.get(retry.org, row.id))?.state).toBe("COMPLETED");

    const dead = harness({ maxAttempts: 1 });
    dead.effect.failTimes = 5;
    const failed = await dead.plane.submit(dead.actor, input({ clientKey: "dead" }));
    await dead.runtime.step();
    expect((await dead.store.get(dead.org, failed.id))?.state).toBe("DEAD_LETTER");
    await dead.runtime.step();
    expect(dead.effect.calls).toBe(1);
  });

  it("keeps running when discovery fails and recovers on the next poll", async () => {
    const ctx = harness();
    let failed = true;
    const runtime = new WorkerRuntime({
      plane: ctx.plane,
      clock: ctx.clock,
      workerId: "worker-1",
      pollIntervalMs: 0,
      concurrency: 1,
      discoverOrganization: async () => {
        if (failed) throw new Error("connection reset");
        return discover(ctx.store, ctx.knownOrgs, ctx.clock);
      },
    });
    await ctx.plane.submit(ctx.actor, input());
    await runtime.step();
    expect(runtime.health().fatalError).toBe("DATABASE_UNAVAILABLE");
    expect(runtime.health().alive).toBe(false);
    failed = false;
    await runtime.step();
    expect(runtime.health().fatalError).toBeNull();
    expect(ctx.effect.calls).toBe(1);
  });

  it("stops claiming after SIGTERM and SIGINT", async () => {
    const ctx = harness();
    let calls = 0;
    const runtime = new WorkerRuntime({
      plane: ctx.plane,
      clock: ctx.clock,
      workerId: "worker-1",
      pollIntervalMs: 0,
      concurrency: 1,
      discoverOrganization: async () => {
        calls += 1;
        return undefined;
      },
    });
    const emitter = new EventEmitter();
    bindWorkerSignals(runtime, emitter);
    const pending = runtime.run();
    await Promise.resolve();
    emitter.emit("SIGTERM");
    await pending;
    const afterStop = calls;
    emitter.emit("SIGINT");
    await runtime.step();
    expect(calls).toBe(afterStop);
  });

  it("writes local health without secrets", async () => {
    const ctx = harness();
    const dir = await mkdtemp(join(tmpdir(), "supermcp-worker-"));
    const healthFile = join(dir, "health.json");
    const runtime = new WorkerRuntime({
      plane: ctx.plane,
      clock: ctx.clock,
      workerId: "worker-1",
      pollIntervalMs: 0,
      concurrency: 1,
      healthFile,
      discoverOrganization: async () => undefined,
    });
    await runtime.step();
    const body = JSON.parse(await readFile(healthFile, "utf8")) as { workerId: string };
    expect(body.workerId).toBe("worker-1");
    expect(JSON.stringify(body)).not.toMatch(/postgres:|password|secret|token/i);
  });

  it("uses wall-clock time in the production clock and rejects a development worker", () => {
    const clock = productionClock();
    expect(clock).toBeInstanceOf(SystemClock);
    expect(Math.abs(clock.now() - Date.now())).toBeLessThan(2_000);
    expect(loadWorkerConfig({ SUPER_MCP_ENVIRONMENT: "production" }).workerConcurrency).toBe(2);
    expect(loadWorkerConfig({ SUPER_MCP_ENVIRONMENT: "production", SUPER_MCP_WORKER_CONCURRENCY: "1" }).workerConcurrency).toBe(1);
    expect(() => loadWorkerConfig({})).toThrow(/SUPER_MCP_ENVIRONMENT/);
  });
});
