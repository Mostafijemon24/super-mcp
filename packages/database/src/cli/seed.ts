import { AdminBootstrap } from "../bootstrap.js";
import { Database } from "../client.js";
import { loadDatabaseConfig } from "../config.js";

/**
 * Safe development seed (§23): two organizations, users, memberships and sample
 * websites/connections. NO real credentials are stored.
 */
async function main(): Promise<void> {
  const config = loadDatabaseConfig();
  const owner = new Database(config.ownerDatabaseUrl);
  const admin = new AdminBootstrap(owner);

  try {
    const alice = await admin.createUser({ email: "alice@orga.example", displayName: "Alice" });
    const bob = await admin.createUser({ email: "bob@orgb.example", displayName: "Bob" });

    const orgA = await admin.createOrganization({ name: "Organization A" });
    const orgB = await admin.createOrganization({ name: "Organization B" });

    await admin.addMembership({ organizationId: orgA.id, userId: alice.id, role: "OWNER" });
    await admin.addMembership({ organizationId: orgB.id, userId: bob.id, role: "OWNER" });

    // Sample tenant data (owner bypasses RLS to insert cross-org fixtures).
    await owner.query(
      `INSERT INTO websites (organization_id, url, name) VALUES
         ($1,'https://a.example','Org A Site'),
         ($2,'https://b.example','Org B Site')
       ON CONFLICT (organization_id, url) DO NOTHING`,
      [orgA.id, orgB.id],
    );
    await owner.query(
      `INSERT INTO subscriptions (organization_id, plan) VALUES ($1,'AGENCY'),($2,'FREE')
       ON CONFLICT (organization_id) DO NOTHING`,
      [orgA.id, orgB.id],
    );

    console.log(
      JSON.stringify(
        {
          users: { alice: alice.id, bob: bob.id },
          organizations: { orgA: orgA.id, orgB: orgB.id },
        },
        null,
        2,
      ),
    );
  } finally {
    await owner.close();
  }
}

main().catch((e) => {
  console.error("Seed error:", e instanceof Error ? e.message : e);
  process.exit(1);
});
