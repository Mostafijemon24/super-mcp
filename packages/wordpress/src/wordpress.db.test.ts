import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AdminBootstrap,
  ConnectorAdminRepository,
  Database,
  PairingRepository,
  PgVaultStore,
  WebsiteRepository,
  WordPressConnectionRepository,
  runMigrations,
  migrationsDir,
} from "@super-mcp/database";
import { CredentialVault, EnvelopeCipher } from "@super-mcp/security";
import type { Principal } from "@super-mcp/authorization";
import { ReferenceConnector } from "@super-mcp/wordpress-reference";
import { WordPressConnectorClient } from "./connector-client.js";
import { WordPressService } from "./service.js";

const APP_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://supermcp_app:supermcp_app@localhost:5432/supermcp_test";
const OWNER_URL =
  process.env.TEST_MIGRATION_DATABASE_URL ?? "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";

const SITE_URL = "https://db-ref.example.com";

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

suite("WordPress vertical — real Postgres (pairing + vault + connector)", () => {
  const appDb = new Database(APP_URL);
  const ownerDb = new Database(OWNER_URL);
  const admin = new AdminBootstrap(ownerDb);
  const vault = new CredentialVault(
    new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() }),
    new PgVaultStore(ownerDb),
  );
  const websites = new WebsiteRepository(appDb);
  const wpConnections = new WordPressConnectionRepository(appDb);
  const pairing = new PairingRepository(appDb);
  const connectorAdmin = new ConnectorAdminRepository(ownerDb);

  let connector: ReferenceConnector | undefined;
  const client = new WordPressConnectorClient({
    transport: { send: (req) => {
      if (!connector) throw new Error("not paired");
      return connector.send(req);
    } },
    ssrf: { allowHosts: ["db-ref.example.com"] },
  });
  const service = new WordPressService({ websites, wpConnections, pairing, connectorAdmin, vault, client });

  let principal: Principal;
  let websiteId: string;

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
    await ownerDb.query("TRUNCATE users, organizations CASCADE");
    const alice = await admin.createUser({ email: "wp-alice@example.com", displayName: "Alice" });
    const org = await admin.createOrganization({ name: "WP Org" });
    await admin.addMembership({ organizationId: org.id, userId: alice.id, role: "MANAGER" });
    principal = { userId: alice.id, organizationId: org.id, role: "MANAGER" };
    const site = await websites.create({ userId: alice.id, organizationId: org.id }, { url: SITE_URL });
    websiteId = site.id;
  });

  afterAll(async () => {
    await Promise.all([appDb.close(), ownerDb.close()]);
  });

  it("pairs through real DB + vault, then diagnoses via the connector", async () => {
    const begin = await service.beginPairing(principal, { websiteId });
    const done = await service.completePairing({ token: begin.token, site: { connectorVersion: "1.0.0" } });
    expect(done.connectionId).toBe(begin.connectionId);
    expect(done.secret).toMatch(/.{20,}/);

    connector = new ReferenceConnector({ secret: done.secret, connectionId: done.connectionId, siteUrl: SITE_URL });

    // Secret must be retrievable from the real vault, tenant-scoped.
    const revealed = await vault.reveal(
      (await wpConnections.getFull(principal, done.connectionId))!.credential_id!,
      principal.organizationId,
    );
    expect(revealed).toBe(done.secret);

    const diag = await service.diagnose(principal, { connectionId: done.connectionId });
    expect(diag.findings.some((f) => f.checkId === "permalinks")).toBe(true);
  });

  it("rejects reuse of the same pairing token at the DB layer (atomic single-use)", async () => {
    const begin = await service.beginPairing(principal, { websiteId });
    await service.completePairing({ token: begin.token, site: { connectorVersion: "1.0.0" } });
    await expect(
      service.completePairing({ token: begin.token, site: { connectorVersion: "1.0.0" } }),
    ).rejects.toBeTruthy();
  });

  it("does not leak the connector secret across tenants in the vault", async () => {
    const begin = await service.beginPairing(principal, { websiteId });
    const done = await service.completePairing({ token: begin.token, site: { connectorVersion: "1.0.0" } });
    const credId = (await wpConnections.getFull(principal, done.connectionId))!.credential_id!;
    // A different org id cannot reveal the secret (AAD + org check).
    const leaked = await vault.reveal(credId, "00000000-0000-0000-0000-000000000000");
    expect(leaked).toBeUndefined();
  });
});
