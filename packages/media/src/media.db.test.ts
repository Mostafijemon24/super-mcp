import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminBootstrap, Database, migrationsDir, runMigrations } from "@super-mcp/database";
import type { Principal } from "@super-mcp/authorization";
import { FakeMediaProvider } from "./fake-provider.js";
import { PgMediaStore } from "./pg-store.js";
import { MediaService } from "./service.js";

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

if (!available) {
  console.warn(`[media-rls] Postgres not reachable at ${OWNER_URL} — skipping RLS tests.`);
}

suite("Phase 18 media RLS", () => {
  const app = new Database(APP_URL);
  const owner = new Database(OWNER_URL);
  const store = new PgMediaStore(app);
  const provider = new FakeMediaProvider("fixture", 1);
  const service = new MediaService({ store, providers: [provider] });

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
  });

  afterAll(async () => {
    await app.close();
    await owner.close();
  });

  it("does not reveal another tenant's job, artifact, or bytes", async () => {
    let last: unknown;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await assertIsolated(new AdminBootstrap(owner), store, service, app);
        return;
      } catch (error) {
        last = error;
      }
    }
    throw last;
  });
});

async function assertIsolated(
  admin: AdminBootstrap,
  store: PgMediaStore,
  service: MediaService,
  app: Database,
): Promise<void> {
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const alice = await admin.createUser({ email: `media-a-${stamp}@example.com`, displayName: "Alice" });
  const bob = await admin.createUser({ email: `media-b-${stamp}@example.com`, displayName: "Bob" });
  const orgA = await admin.createOrganization({ name: `Media A ${stamp}` });
  const orgB = await admin.createOrganization({ name: `Media B ${stamp}` });
  await admin.addMembership({ organizationId: orgA.id, userId: alice.id, role: "OWNER" });
  await admin.addMembership({ organizationId: orgB.id, userId: bob.id, role: "OWNER" });
  const scopeA: Principal = { userId: alice.id, organizationId: orgA.id, role: "OWNER" };
  const scopeB: Principal = { userId: bob.id, organizationId: orgB.id, role: "OWNER" };
  const connectionA = `media-a-${stamp}`;
  const connectionB = `media-b-${stamp}`;
  await store.addConnection({ id: connectionA, organizationId: orgA.id, providerId: "fixture" });
  await store.addConnection({ id: connectionB, organizationId: orgB.id, providerId: "fixture" });
  const result = await service.generate(scopeA, {
    connectionId: connectionA,
    prompt: "a red square",
    model: "fixture-image",
    size: "64x64",
  });
  const jobId = String(result.jobId);
  const artifactId = (result.artifacts as { artifactId: string }[])[0]!.artifactId;
  expect(await store.getJob(scopeB.organizationId, jobId)).toBeUndefined();
  expect(await store.getArtifact(scopeB.organizationId, artifactId)).toBeUndefined();
  const artifact = await store.getArtifact(scopeA.organizationId, artifactId);
  expect(artifact).toBeDefined();
  expect(await store.getBytes(scopeB.organizationId, artifact!.storageKey)).toBeUndefined();
  const updated = await app.withTenant(
    { organizationId: scopeB.organizationId, userId: scopeB.userId },
    (q) => q.query("UPDATE media_jobs SET state = 'FAILED' WHERE id = $1 RETURNING id", [jobId]),
  );
  expect(updated).toEqual([]);
  const deleted = await app.withTenant(
    { organizationId: scopeB.organizationId, userId: scopeB.userId },
    (q) => q.query("DELETE FROM media_artifacts WHERE id = $1 RETURNING id", [artifactId]),
  );
  expect(deleted).toEqual([]);
  expect((await store.getJob(scopeA.organizationId, jobId))?.state).toBe("COMPLETED");
  expect(await app.query("SELECT id FROM media_jobs WHERE id = $1", [jobId])).toEqual([]);
  expect(await store.getConnection(scopeA.organizationId, connectionB)).toBeUndefined();
}
