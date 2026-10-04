import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminBootstrap, Database, migrationsDir, runMigrations } from "@super-mcp/database";
import type { Principal } from "@super-mcp/authorization";
import { ScriptedConnector } from "./fixture.js";
import { PgFederationStore } from "./pg-store.js";
import { FederationService } from "./service.js";

const APP_URL = process.env.TEST_DATABASE_URL ?? "postgres://supermcp_app:supermcp_app@localhost:5432/supermcp_test";
const OWNER_URL = process.env.TEST_MIGRATION_DATABASE_URL ?? "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";
const ENDPOINT = "https://mcp.example.com/mcp";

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

if (!available) {
  console.warn(`[federation-rls] Postgres not reachable at ${OWNER_URL} — skipping RLS tests.`);
}

suite("Phase 19 federation RLS", () => {
  const app = new Database(APP_URL);
  const owner = new Database(OWNER_URL);

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
  });

  afterAll(async () => {
    await app.close();
    await owner.close();
  });

  it("does not reveal another tenant's server or tool", async () => {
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
  const alice = await admin.createUser({ email: `fed-a-${stamp}@example.com`, displayName: "Alice" });
  const bob = await admin.createUser({ email: `fed-b-${stamp}@example.com`, displayName: "Bob" });
  const orgA = await admin.createOrganization({ name: `Fed A ${stamp}` });
  const orgB = await admin.createOrganization({ name: `Fed B ${stamp}` });
  await admin.addMembership({ organizationId: orgA.id, userId: alice.id, role: "OWNER" });
  await admin.addMembership({ organizationId: orgB.id, userId: bob.id, role: "OWNER" });
  const scopeA: Principal = { userId: alice.id, organizationId: orgA.id, role: "OWNER" };
  const scopeB: Principal = { userId: bob.id, organizationId: orgB.id, role: "OWNER" };
  const connector = new ScriptedConnector();
  const service = new FederationService({
    store: new PgFederationStore(app),
    connector,
    resolver: async () => ["1.1.1.1"],
  });
  const created = await service.register(scopeA, { displayName: "Tenant A", endpoint: ENDPOINT });
  const serverId = String(created.serverId);
  await service.enableServer(scopeA, serverId);
  await service.refresh(scopeA, serverId);
  const tools = (await service.listTools(scopeA, serverId)).tools as { toolId: string }[];
  expect(tools.length).toBeGreaterThan(0);
  await expect(service.inspectServer(scopeB, serverId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service.listTools(scopeB, serverId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service.enableServer(scopeB, serverId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(service.enableTool(scopeB, tools[0]!.toolId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  const hidden = await app.query("SELECT id FROM mcp_federation_servers");
  expect(hidden).toEqual([]);
  const hiddenTools = await app.query("SELECT id FROM mcp_federation_tools");
  expect(hiddenTools).toEqual([]);
  const updated = await app.withTenant({ organizationId: orgB.id, userId: bob.id }, (db) => db.query(
    "UPDATE mcp_federation_servers SET enabled = true WHERE id = $1 RETURNING id",
    [serverId],
  ));
  expect(updated).toEqual([]);
  expect(connector.calls).toHaveLength(0);
}
