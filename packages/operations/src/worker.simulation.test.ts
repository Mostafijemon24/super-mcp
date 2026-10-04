import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminBootstrap, Database, migrationsDir, runMigrations } from "@super-mcp/database";
import { ManualClock } from "./clock.js";
import { DEFAULT_OPERATIONS_CONFIG } from "./config.js";
import { PgControlStore } from "./pg-store.js";
import { ControlPlane } from "./service.js";
import type { ExecutionEffect } from "./types.js";
import { LiveWorld } from "./world.js";
import { WorkerRuntime } from "./worker.js";

const APP_URL = process.env.TEST_DATABASE_URL ?? "postgres://supermcp_app:supermcp_app@localhost:5432/supermcp_test";
const OWNER_URL = process.env.TEST_MIGRATION_DATABASE_URL ?? "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";

async function postgresAvailable(): Promise<boolean> {
  const db = new Database(OWNER_URL, { connectionTimeoutMillis: 1500 });
  try {
    await db.query("SELECT 1 AS ok");
    await db.close();
    return true;
  } catch {
    await db.close().catch(() => undefined);
    return false;
  }
}

const available = await postgresAvailable();
const suite = available ? describe : describe.skip;

if (!available) {
  console.warn("[phase-23b] Postgres not reachable — local production simulation skipped.");
}

suite("local production simulation", () => {
  const app = new Database(APP_URL);
  const owner = new Database(OWNER_URL);

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
  });

  afterAll(async () => {
    await app.close();
    await owner.close();
  });

  it("runs two workers against one Postgres queue without crossing tenants", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const admin = new AdminBootstrap(owner);
    const userA = await admin.createUser({ email: `runtime-a-${stamp}@example.com` });
    const userB = await admin.createUser({ email: `runtime-b-${stamp}@example.com` });
    const orgA = await admin.createOrganization({ name: `Runtime A ${stamp}` });
    const orgB = await admin.createOrganization({ name: `Runtime B ${stamp}` });
    await admin.addMembership({ organizationId: orgA.id, userId: userA.id, role: "OWNER" });
    await admin.addMembership({ organizationId: orgB.id, userId: userB.id, role: "VIEWER" });

    const clock = new ManualClock();
    await owner.query(
      `UPDATE control_executions
          SET not_before = '2099-01-01T00:00:00.000Z'
        WHERE (
          state IN ('QUEUED', 'WAITING', 'RETRY_WAIT')
          AND (not_before IS NULL OR not_before <= $1::timestamptz)
        ) OR (
          state IN ('CLAIMED', 'RUNNING', 'VERIFYING')
          AND lease_expires_at IS NOT NULL
          AND lease_expires_at <= $1::timestamptz
        )`,
      [clock.iso()],
    );
    const store = new PgControlStore(app);
    const seen: string[] = [];
    const effect: ExecutionEffect = {
      async perform(record) {
        seen.push(record.organizationId);
        return { sent: true, verified: true, unknown: false, outputHash: "sim" };
      },
    };
    const config = { ...DEFAULT_OPERATIONS_CONFIG, environment: "test" as const, pollIntervalMs: 0, workerConcurrency: 1, leaseMs: 30_000, heartbeatMs: 5_000 };
    const world = new LiveWorld();
    world.permissions.set(userA.id, new Set(["operations.execute"]));
    const submitter = new ControlPlane(store, world, effect, config, clock);
    await submitter.submit({ actorId: userA.id, organizationId: orgA.id }, {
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
      clientKey: `sim-${stamp}`,
      planId: "plan-1",
      stepId: "step-1",
      requestId: "req-1",
      capabilityHash: "hash-1",
      planHash: "plan-hash-1",
    });

    const workerWorld = new LiveWorld();
    const workerPlane = new ControlPlane(store, workerWorld, effect, config, clock);
    const makeWorker = (workerId: string) => new WorkerRuntime({
      plane: workerPlane,
      clock,
      workerId,
      pollIntervalMs: 0,
      concurrency: 1,
      database: app,
      discoverOrganization: (now) => store.discoverOrganization(now),
    });
    const worker1 = makeWorker("worker-1");
    const worker2 = makeWorker("worker-2");
    await Promise.all([worker1.step(), worker2.step()]);
    expect(seen).toEqual([orgA.id]);
    const completed = await store.get(orgA.id, (await store.list(orgA.id))[0]!.id);
    expect(completed?.state).toBe("COMPLETED");

    const restarted = makeWorker("worker-restarted");
    await restarted.step();
    expect(seen).toEqual([orgA.id]);
    restarted.stop();
    await restarted.run();

    const hidden = await app.withTenant({ organizationId: orgB.id, userId: userB.id }, (db) => db.query(
      "SELECT id FROM control_executions WHERE organization_id = $1",
      [orgA.id],
    ));
    expect(hidden).toEqual([]);
    const queue = await app.query<{ name: string | null }>("SELECT to_regclass('public.control_executions') AS name");
    expect(queue[0]?.name).toBe("control_executions");
  });
});
