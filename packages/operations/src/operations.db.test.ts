import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminBootstrap, Database, migrationsDir, runMigrations } from "@super-mcp/database";
import { auditHash } from "./hash.js";
import { CLAIM_SQL } from "./store.js";

const APP_URL = process.env.TEST_DATABASE_URL ?? "postgres://supermcp_app:supermcp_app@localhost:5432/supermcp_test";
const OWNER_URL = process.env.TEST_MIGRATION_DATABASE_URL ?? "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";

async function postgresAvailable(): Promise<boolean> {
  const db = new Database(OWNER_URL, { connectionTimeoutMillis: 1500, query_timeout: 5_000 });
  try {
    await db.query("SELECT 1");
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
  console.warn(`[operations-rls] Postgres not reachable at ${OWNER_URL} — skipping RLS tests.`);
}

suite("Phase 22 control plane RLS", () => {
  const app = new Database(APP_URL);
  const owner = new Database(OWNER_URL);

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
  });

  afterAll(async () => {
    await app.close();
    await owner.close();
  });

  it("isolates executions, rejects audit updates, and claims a job once", async () => {
    let last: unknown;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await assertControlPlane(new AdminBootstrap(owner), app, owner);
        return;
      } catch (error) {
        last = error;
      }
    }
    throw last;
  });
});

async function assertControlPlane(admin: AdminBootstrap, app: Database, owner: Database): Promise<void> {
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const alice = await admin.createUser({ email: `ops-a-${stamp}@example.com`, displayName: "Alice" });
  const bob = await admin.createUser({ email: `ops-b-${stamp}@example.com`, displayName: "Bob" });
  const orgA = await admin.createOrganization({ name: `Ops A ${stamp}` });
  const orgB = await admin.createOrganization({ name: `Ops B ${stamp}` });
  await admin.addMembership({ organizationId: orgA.id, userId: alice.id, role: "OWNER" });
  await admin.addMembership({ organizationId: orgB.id, userId: bob.id, role: "OWNER" });
  const executionId = `smcp_exec_${stamp}`;
  const auditId = `smcp_audit_${stamp}`;
  const now = new Date().toISOString();
  await owner.query(
    `INSERT INTO control_executions (
      id, organization_id, request_id, actor_id, capability_id, provider, operation, target_key, target_binding,
      idempotency_key, idempotency_expires_at, state, fencing_token, attempt, max_attempts, queued_at,
      capability_hash, policy_version, mutation, idempotent, high_risk, provider_sent, verification_state,
      environment, resource_environment, kind, lock_mode
    ) VALUES (
      $1,$2,'req','actor','cap','fixture','read','target','binding',$3,$4,'QUEUED',0,0,3,$4,
      'hash','operations-policy-1',false,true,false,false,'PENDING','test','test','general','CONFLICT'
    )`,
    [executionId, orgA.id, `idem-${stamp}`, now],
  );
  const body = {
    id: auditId,
    organizationId: orgA.id,
    executionId,
    planId: null,
    actorId: "actor",
    provider: "fixture",
    capabilityId: "cap",
    action: "queued",
    outcome: "QUEUED",
    createdAt: now,
  };
  const rowHash = auditHash("genesis", body);
  await owner.query(
    `INSERT INTO control_audit (
      id, organization_id, execution_id, plan_id, actor_id, provider, capability_id, action, outcome, prev_hash, row_hash, created_at
    ) VALUES ($1,$2,$3,NULL,'actor','fixture','cap','queued','QUEUED','genesis',$4,$5)`,
    [auditId, orgA.id, executionId, rowHash, now],
  );

  const hidden = await app.query("SELECT id FROM control_executions WHERE id = $1", [executionId]);
  expect(hidden).toEqual([]);
  const seen = await app.withTenant({ organizationId: orgA.id, userId: alice.id }, (db) => db.query<{ id: string }>("SELECT id FROM control_executions WHERE id = $1", [executionId]));
  expect(seen.map((row) => row.id)).toEqual([executionId]);
  const denied = await app.withTenant({ organizationId: orgB.id, userId: bob.id }, (db) => db.query("SELECT id FROM control_executions WHERE id = $1", [executionId]));
  expect(denied).toEqual([]);
  const updated = await app.withTenant({ organizationId: orgA.id, userId: alice.id }, (db) => db.query(
    "UPDATE control_audit SET action = 'tamper' WHERE id = $1 RETURNING id",
    [auditId],
  ));
  expect(updated).toEqual([]);
  const purged = await app.withTenant({ organizationId: orgA.id, userId: alice.id }, (db) => db.query(
    "DELETE FROM control_audit WHERE id = $1 RETURNING id",
    [auditId],
  ));
  expect(purged).toEqual([]);

  await owner.query("UPDATE control_audit SET action = 'tampered' WHERE id = $1", [auditId]);
  const tampered = await owner.query<{ action: string; prev_hash: string; row_hash: string; created_at: Date }>(
    "SELECT action, prev_hash, row_hash, created_at FROM control_audit WHERE id = $1",
    [auditId],
  );
  const current = tampered[0]!;
  const recomputed = auditHash("genesis", { ...body, action: current.action, createdAt: now });
  expect(recomputed).not.toBe(current.row_hash);

  const plan = await owner.query<{ "QUERY PLAN": string }>(`EXPLAIN (FORMAT TEXT) ${CLAIM_SQL}`, [orgA.id, "worker-a", "30000"]);
  expect(plan.length).toBeGreaterThan(0);
  console.info(`[phase22-explain] ${plan.map((row) => row["QUERY PLAN"]).join(" ")}`);

  const crossTenant = await app.withTenant({ organizationId: orgB.id, userId: bob.id }, (db) => db.query(
    CLAIM_SQL,
    [orgA.id, "worker-b", "30000"],
  ));
  expect(crossTenant).toEqual([]);
  const [first, second] = await Promise.all([
    app.withTenant({ organizationId: orgA.id, userId: alice.id }, (db) => db.query<{ id: string }>(CLAIM_SQL, [orgA.id, "worker-a", "30000"])),
    app.withTenant({ organizationId: orgA.id, userId: alice.id }, (db) => db.query<{ id: string }>(CLAIM_SQL, [orgA.id, "worker-b", "30000"])),
  ]);
  expect([first, second].filter((rows) => rows.length === 1)).toHaveLength(1);
  const outsider = await app.withTenant({ organizationId: orgB.id, userId: bob.id }, (db) => db.query(
    "SELECT id FROM control_executions WHERE id = $1",
    [executionId],
  ));
  expect(outsider).toEqual([]);

  await owner.query("DELETE FROM control_audit WHERE id = $1", [auditId]);
  await owner.query("DELETE FROM control_executions WHERE id = $1", [executionId]);
  await owner.query(
    `INSERT INTO control_executions (
      id, organization_id, request_id, actor_id, capability_id, provider, operation, target_key, target_binding,
      idempotency_key, idempotency_expires_at, state, fencing_token, attempt, max_attempts, queued_at,
      capability_hash, policy_version, mutation, idempotent, high_risk, provider_sent, verification_state,
      environment, resource_environment, kind, lock_mode
    ) VALUES (
      $1,$2,'req','actor','cap','fixture','read','target','binding',$3,$4,'QUEUED',0,0,3,$4,
      'hash','operations-policy-1',false,true,false,false,'PENDING','test','test','general','CONFLICT'
    )`,
    [executionId, orgA.id, `idem-restored-${stamp}`, now],
  );
  const restored = await app.withTenant({ organizationId: orgA.id, userId: alice.id }, (db) => db.query<{ state: string }>("SELECT state FROM control_executions WHERE id = $1", [executionId]));
  expect(restored[0]?.state).toBe("QUEUED");
  const stillHidden = await app.withTenant({ organizationId: orgB.id, userId: bob.id }, (db) => db.query("SELECT id FROM control_executions WHERE id = $1", [executionId]));
  expect(stillHidden).toEqual([]);
}
