import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConnectionStatus } from "@super-mcp/core";
import type { Connection, PendingAuthorization } from "@super-mcp/connections";
import { AdminBootstrap } from "./bootstrap.js";
import { Database } from "./client.js";
import { runMigrations } from "./migrator.js";
import { migrationsDir } from "./paths.js";
import { PgConnectionStore, PgPendingAuthorizationStore } from "./oauth-connections.js";

const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ?? "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";

async function postgresAvailable(): Promise<boolean> {
  const db = new Database(OWNER_URL, { connectionTimeoutMillis: 1500 });
  try {
    await db.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await db.close().catch(() => undefined);
  }
}

const available = await postgresAvailable();
const suite = available ? describe : describe.skip;

suite("OAuth connection stores — real Postgres (Phase 9)", () => {
  const ownerDb = new Database(OWNER_URL);
  const admin = new AdminBootstrap(ownerDb);
  const store = new PgConnectionStore(ownerDb);
  const pending = new PgPendingAuthorizationStore(ownerDb);

  let orgA = "";
  let orgB = "";
  let userA = "";
  let userB = "";

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
    await ownerDb.query("TRUNCATE users, organizations CASCADE");
    const a = await admin.createUser({ email: "ga-a@example.com" });
    const b = await admin.createUser({ email: "ga-b@example.com" });
    const oa = await admin.createOrganization({ name: "GA Org A" });
    const ob = await admin.createOrganization({ name: "GA Org B" });
    await admin.addMembership({ organizationId: oa.id, userId: a.id, role: "MANAGER" });
    await admin.addMembership({ organizationId: ob.id, userId: b.id, role: "MANAGER" });
    orgA = oa.id;
    orgB = ob.id;
    userA = a.id;
    userB = b.id;
  });

  afterAll(async () => {
    await ownerDb.close().catch(() => undefined);
  });

  function conn(org: string, user: string): Connection {
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      organizationId: org,
      userId: user,
      providerId: "google-ads",
      status: ConnectionStatus.CONNECTED,
      account: { accountId: "123", customers: [{ id: "200", resourceName: "customers/200", manager: false }] } as unknown as Connection["account"],
      scopes: ["googleads.campaign.read"],
      credentialId: "cred_x",
      createdAt: now,
      updatedAt: now,
    };
  }

  it("round-trips a connection and preserves rich account JSON", async () => {
    const c = conn(orgA, userA);
    await store.create(c);
    const got = await store.get(c.id, orgA);
    expect(got?.providerId).toBe("google-ads");
    const account = got?.account as unknown as { customers?: Array<{ id: string }> };
    expect(account?.customers?.[0]?.id).toBe("200");
  });

  it("isolates connections across tenants (IDOR-safe)", async () => {
    const c = conn(orgA, userA);
    await store.create(c);
    // Another tenant cannot read it by id.
    expect(await store.get(c.id, orgB)).toBeUndefined();
    // Listing is scoped per org.
    const bList = await store.listByProvider(orgB, "google-ads");
    expect(bList.find((x) => x.id === c.id)).toBeUndefined();
  });

  it("updates account context (hierarchy persistence)", async () => {
    const c = conn(orgA, userA);
    await store.create(c);
    const updated: Connection = {
      ...c,
      account: { accountId: "123", selectedCustomerId: "200" } as unknown as Connection["account"],
      updatedAt: new Date().toISOString(),
    };
    await store.update(updated);
    const got = await store.get(c.id, orgA);
    const account = got?.account as unknown as { selectedCustomerId?: string };
    expect(account?.selectedCustomerId).toBe("200");
  });

  it("consumes a pending authorization exactly once (single-use)", async () => {
    const p: PendingAuthorization = {
      state: `st_${crypto.randomUUID()}`,
      organizationId: orgA,
      userId: userA,
      providerId: "google-ads",
      codeVerifier: "verifier",
      redirectUri: "https://x/cb",
      scopes: ["https://www.googleapis.com/auth/adwords"],
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    };
    await pending.put(p);
    const first = await pending.take(p.state);
    expect(first?.codeVerifier).toBe("verifier");
    const second = await pending.take(p.state);
    expect(second).toBeUndefined();
    void userB;
  });
});
