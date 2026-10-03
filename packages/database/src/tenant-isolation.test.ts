import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { Database, type TenantContext } from "./client.js";
import { runMigrations } from "./migrator.js";
import { migrationsDir } from "./paths.js";
import { AdminBootstrap } from "./bootstrap.js";
import {
  AuditRepository,
  ConnectionRepository,
  MembershipRepository,
  TaskRepository,
  WebsiteRepository,
} from "./repositories.js";

const APP_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://supermcp_app:supermcp_app@localhost:5432/supermcp_test";
const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";

/** Skip (don't fail) the suite if no Postgres is reachable, so CI without a DB
 *  still passes other packages. Locally and in DB-enabled CI it runs for real. */
async function postgresAvailable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: OWNER_URL, connectionTimeoutMillis: 1500 });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

const available = await postgresAvailable();
const suite = available ? describe : describe.skip;

if (!available) {
  console.warn(`[tenant-isolation] Postgres not reachable at ${OWNER_URL} — skipping RLS tests.`);
}

suite("Phase 6 — database tenant isolation (RLS)", () => {
  const app = new Database(APP_URL);
  const owner = new Database(OWNER_URL);
  const admin = new AdminBootstrap(owner);
  const websites = new WebsiteRepository(app);
  const connections = new ConnectionRepository(app);
  const tasks = new TaskRepository(app);
  const audits = new AuditRepository(app);
  const memberships = new MembershipRepository(app);

  let ctxA: TenantContext;
  let ctxB: TenantContext;
  let aliceId: string;
  let orgAId: string;
  let orgBId: string;
  let websiteAId: string;
  let websiteBId: string;

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
    // Clean slate (owner bypasses RLS).
    await owner.query("TRUNCATE users, organizations CASCADE");

    const alice = await admin.createUser({ email: "alice@orga.example", displayName: "Alice" });
    const bob = await admin.createUser({ email: "bob@orgb.example", displayName: "Bob" });
    aliceId = alice.id;
    const orgA = await admin.createOrganization({ name: "Organization A" });
    const orgB = await admin.createOrganization({ name: "Organization B" });
    orgAId = orgA.id;
    orgBId = orgB.id;
    await admin.addMembership({ organizationId: orgA.id, userId: alice.id, role: "OWNER" });
    await admin.addMembership({ organizationId: orgB.id, userId: bob.id, role: "OWNER" });

    ctxA = { userId: alice.id, organizationId: orgA.id };
    ctxB = { userId: bob.id, organizationId: orgB.id };

    const wa = await websites.create(ctxA, { url: "https://a.example", name: "Site A" });
    const wb = await websites.create(ctxB, { url: "https://b.example", name: "Site B" });
    websiteAId = wa.id;
    websiteBId = wb.id;
  });

  afterAll(async () => {
    await app.close();
    await owner.close();
  });

  it("returns zero rows without a tenant context (secure default)", async () => {
    const rows = await app.query("SELECT * FROM websites");
    expect(rows).toHaveLength(0);
  });

  it("each tenant sees only its own websites", async () => {
    const aList = await websites.list(ctxA);
    const bList = await websites.list(ctxB);
    expect(aList.map((w) => w.id)).toEqual([websiteAId]);
    expect(bList.map((w) => w.id)).toEqual([websiteBId]);
  });

  it("blocks IDOR: A cannot read, update or delete B's website by id", async () => {
    expect(await websites.get(ctxA, websiteBId)).toBeUndefined();
    expect(await websites.update(ctxA, websiteBId, { name: "hacked" })).toBeUndefined();
    expect(await websites.delete(ctxA, websiteBId)).toBe(0);
    // B's website is untouched.
    expect((await websites.get(ctxB, websiteBId))?.name).toBe("Site B");
  });

  it("prevents enumeration: A's list never contains B's ids", async () => {
    const aIds = (await websites.list(ctxA)).map((w) => w.id);
    expect(aIds).not.toContain(websiteBId);
  });

  it("enforces WITH CHECK: A cannot insert a row tagged with B's org", async () => {
    await expect(
      app.withTenant(ctxA, (q) =>
        q.query(
          "INSERT INTO websites (organization_id, url) VALUES ($1, $2)",
          [orgBId, "https://evil.example"],
        ),
      ),
    ).rejects.toThrow();
  });

  it("isolates connections across tenants", async () => {
    const ca = await connections.create(ctxA, { providerId: "google-ads" });
    expect(await connections.get(ctxB, ca.id)).toBeUndefined();
    expect(await connections.get(ctxA, ca.id)).toBeDefined();
  });

  it("isolates tasks and worker fetch-by-id across tenants", async () => {
    const ta = await tasks.create(ctxA, { command: "repair site" });
    // A worker running in B's context cannot act on A's task even with its id.
    expect(await tasks.getForWorker(ctxB, ta.id)).toBeUndefined();
    expect(await tasks.getForWorker(ctxA, ta.id)).toBeDefined();
  });

  it("keeps audit logs tenant-isolated and append-only for the app role", async () => {
    await audits.record(ctxA, { resource: "website", action: "create", result: "ok" });
    const aAudit = await audits.list(ctxA);
    const bAudit = await audits.list(ctxB);
    expect(aAudit.length).toBeGreaterThan(0);
    expect(aAudit.every((r) => r.organization_id === orgAId)).toBe(true);
    expect(bAudit.every((r) => r.organization_id === orgBId)).toBe(true);

    // App role must not be able to UPDATE or DELETE audit history.
    await expect(
      app.withTenant(ctxA, (q) => q.query("UPDATE audit_logs SET result = 'tampered'")),
    ).rejects.toThrow();
  });

  it("gates org switching on membership (§5, §15)", async () => {
    // Alice belongs only to Org A.
    const orgs = await memberships.listOrganizationsForUser(aliceId);
    expect(orgs.map((o) => o.id)).toEqual([orgAId]);

    // Resolving a context for an org she is NOT a member of must be rejected,
    // BEFORE any tenant query runs.
    await expect(memberships.requireContext(aliceId, orgBId)).rejects.toThrow(/not an active member/);

    const resolved = await memberships.requireContext(aliceId, orgAId);
    expect(resolved).toMatchObject({ organizationId: orgAId, role: "OWNER" });
  });
});
