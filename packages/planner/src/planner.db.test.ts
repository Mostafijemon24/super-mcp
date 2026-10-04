import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminBootstrap, Database, migrationsDir, runMigrations } from "@super-mcp/database";
import type { Principal } from "@super-mcp/authorization";
import { ProviderRegistry, ToolCategory, ToolExecutor, ToolRegistry, ToolRiskLevel, ToolStatus } from "@super-mcp/registry";
import { z } from "zod";
import { PgPlannerStore } from "./pg-store.js";
import { PlannerService } from "./service.js";

const APP_URL = process.env.TEST_DATABASE_URL ?? "postgres://supermcp_app:supermcp_app@localhost:5432/supermcp_test";
const OWNER_URL = process.env.TEST_MIGRATION_DATABASE_URL ?? "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";

async function postgresAvailable(): Promise<boolean> {
  const db = new Database(OWNER_URL, { connectionTimeoutMillis: 1500 });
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

if (!available) console.warn(`[planner-rls] Postgres not reachable at ${OWNER_URL} — skipping RLS tests.`);

suite("Phase 20 planner RLS", () => {
  const app = new Database(APP_URL);
  const owner = new Database(OWNER_URL);

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
  });

  afterAll(async () => {
    await app.close();
    await owner.close();
  });

  it("does not reveal another tenant's plan", async () => {
    let last: unknown;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await assertIsolated(new AdminBootstrap(owner), app);
        return;
      } catch (error) {
        last = error;
      }
    }
    throw last;
  });
});

async function assertIsolated(admin: AdminBootstrap, app: Database): Promise<void> {
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const alice = await admin.createUser({ email: `plan-a-${stamp}@example.com`, displayName: "Alice" });
  const bob = await admin.createUser({ email: `plan-b-${stamp}@example.com`, displayName: "Bob" });
  const orgA = await admin.createOrganization({ name: `Plan A ${stamp}` });
  const orgB = await admin.createOrganization({ name: `Plan B ${stamp}` });
  await admin.addMembership({ organizationId: orgA.id, userId: alice.id, role: "OWNER" });
  await admin.addMembership({ organizationId: orgB.id, userId: bob.id, role: "OWNER" });
  const scopeA: Principal = { userId: alice.id, organizationId: orgA.id, role: "OWNER" };
  const scopeB: Principal = { userId: bob.id, organizationId: orgB.id, role: "OWNER" };
  const registry = new ToolRegistry();
  registry.registerTool({
    id: "wordpress.site.health",
    name: "Health",
    version: "1.0.0",
    description: "Read site health.",
    category: ToolCategory.WORDPRESS,
    inputSchema: z.object({}).strict(),
    riskLevel: ToolRiskLevel.READ,
    permissions: ["wordpress.read"],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    status: ToolStatus.ACTIVE,
    handler: async () => ({ ok: true }),
  });
  const service = new PlannerService({
    registry,
    providers: new ProviderRegistry(),
    executor: new ToolExecutor({ registry, providers: new ProviderRegistry() }),
    store: new PgPlannerStore(app),
  });
  const created = await service.generatePlan(scopeA, { objective: "Check WordPress site health." });
  await expect(service.status(scopeB, String(created.planId))).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service.execute(scopeB, String(created.planId))).rejects.toMatchObject({ code: "NOT_FOUND" });
  const hidden = await app.query("SELECT id FROM agent_plans");
  expect(hidden).toEqual([]);
  const hiddenSteps = await app.query("SELECT id FROM agent_plan_steps");
  expect(hiddenSteps).toEqual([]);
  const updated = await app.withTenant({ organizationId: orgB.id, userId: bob.id }, (db) => db.query(
    "UPDATE agent_plans SET state = 'CANCELED' WHERE id = $1 RETURNING id",
    [created.planId],
  ));
  expect(updated).toEqual([]);
}
