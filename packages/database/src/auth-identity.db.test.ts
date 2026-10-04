import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { AuthIdentityStore } from "./auth-identity.js";
import { Database } from "./client.js";
import { runMigrations } from "./migrator.js";
import { migrationsDir } from "./paths.js";

const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ??
  "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";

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

suite("auth subject bootstrap", () => {
  const owner = new Database(OWNER_URL);
  const identities = new AuthIdentityStore(owner);
  const stamp = `auth0|test-${Date.now()}`;

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
  });

  afterAll(async () => {
    await owner.query("DELETE FROM users WHERE auth_subject LIKE 'auth0|test-%'");
    await owner.close();
  });

  it("creates an owner membership once and keeps a suspended subject closed", async () => {
    const first = await identities.resolve(stamp, "Owner@Example.com");
    const second = await identities.resolve(stamp, "someone-else@example.com");
    expect(second).toEqual(first);
    expect(first.role).toBe("OWNER");

    const stored = await owner.query<{ auth_subject: string; email: string; name: string }>(
      `SELECT u.auth_subject, u.email, o.name
         FROM users u
         JOIN memberships m ON m.user_id = u.id
         JOIN organizations o ON o.id = m.organization_id
        WHERE u.id = $1`,
      [first.userId],
    );
    expect(stored[0]).toMatchObject({
      auth_subject: stamp,
      email: "owner@example.com",
      name: "Default Organization",
    });

    const other = await identities.resolve(`${stamp}-other`);
    expect(other.userId).not.toBe(first.userId);
    expect(other.organizationId).not.toBe(first.organizationId);
    expect(other.role).toBe("OWNER");

    await owner.query(
      "UPDATE memberships SET status = 'SUSPENDED' WHERE user_id = $1",
      [other.userId],
    );
    await expect(identities.resolve(`${stamp}-other`)).rejects.toThrow(/no active membership/);
    const orgs = await owner.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM memberships WHERE user_id = $1",
      [other.userId],
    );
    expect(orgs[0]?.count).toBe("1");
  });
});

if (!available) {
  console.warn("[auth-identity] Postgres not reachable — bootstrap test skipped.");
}
