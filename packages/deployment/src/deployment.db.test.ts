import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminBootstrap, ConnectionRepository, Database, migrationsDir, runMigrations } from "@super-mcp/database";
import { PgDeploymentStore } from "./pg-store.js";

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
  console.warn(`[deployment-rls] Postgres not reachable at ${OWNER_URL} — skipping RLS tests.`);
}

suite("Phase 14 deployment RLS", () => {
  const app = new Database(APP_URL);
  const owner = new Database(OWNER_URL);
  const store = new PgDeploymentStore(app);
  const connections = new ConnectionRepository(app);
  let scopeA: { organizationId: string; userId: string };
  let scopeB: { organizationId: string; userId: string };
  let githubA: string;
  let awsA: string;

  beforeAll(async () => {
    await runMigrations(OWNER_URL, migrationsDir());
    const admin = new AdminBootstrap(owner);
    const stamp = Date.now();
    const alice = await admin.createUser({ email: `deploy-a-${stamp}@example.com`, displayName: "Alice" });
    const bob = await admin.createUser({ email: `deploy-b-${stamp}@example.com`, displayName: "Bob" });
    const orgA = await admin.createOrganization({ name: "Deploy A" });
    const orgB = await admin.createOrganization({ name: "Deploy B" });
    await admin.addMembership({ organizationId: orgA.id, userId: alice.id, role: "OWNER" });
    await admin.addMembership({ organizationId: orgB.id, userId: bob.id, role: "OWNER" });
    scopeA = { organizationId: orgA.id, userId: alice.id };
    scopeB = { organizationId: orgB.id, userId: bob.id };
    githubA = (await connections.create(scopeA, { providerId: "github" })).id;
    awsA = (await connections.create(scopeA, { providerId: "aws" })).id;
  });

  afterAll(async () => {
    await app.close();
    await owner.close();
  });

  it("does not reveal another tenant's binding or deployment by id", async () => {
    const binding = await store.createBinding(scopeA, {
      organizationId: scopeA.organizationId,
      name: "web",
      environment: "staging",
      githubConnectionId: githubA,
      githubRepositoryId: "100",
      githubRepositoryFullName: "acme/widgets",
      githubInstallationId: "42",
      awsConnectionId: awsA,
      awsAccountId: "123456789012",
      awsRegion: "us-east-1",
      ecsClusterArn: "arn:aws:ecs:us-east-1:123456789012:cluster/web",
      ecsServiceArn: "arn:aws:ecs:us-east-1:123456789012:service/web/api",
      ecrRepositoryArn: "arn:aws:ecr:us-east-1:123456789012:repository/api",
      taskDefinitionFamily: "api",
      containerName: "api",
      createdBy: scopeA.userId,
    }, new Date().toISOString());
    expect(await store.getBinding(scopeB, binding.id)).toBeUndefined();
    expect(await store.listBindings(scopeB)).toEqual([]);
    expect(await store.renameBinding(scopeB, binding.id, "stolen", new Date().toISOString())).toBeUndefined();
    expect(await store.disableBinding(scopeB, binding.id, new Date().toISOString())).toBeUndefined();
    expect((await store.getBinding(scopeA, binding.id))?.active).toBe(true);
    const deployment = await store.insertDeployment(scopeA, {
      id: randomUUID(),
      organizationId: scopeA.organizationId,
      bindingId: binding.id,
      actorId: scopeA.userId,
      environment: "staging",
      commitSha: "a".repeat(40),
      currentTaskDefinition: "arn:aws:ecs:us-east-1:123456789012:task-definition/api:1",
      targetTaskDefinition: "arn:aws:ecs:us-east-1:123456789012:task-definition/api:2",
      targetImageDigest: `sha256:${"ab".repeat(32)}`,
      awsAccountId: "123456789012",
      awsRegion: "us-east-1",
      ecsClusterArn: "arn:aws:ecs:us-east-1:123456789012:cluster/web",
      ecsServiceArn: "arn:aws:ecs:us-east-1:123456789012:service/web/api",
      idempotencyKey: randomUUID(),
    }, new Date().toISOString());
    expect(await store.getDeployment(scopeB, deployment.row.id)).toBeUndefined();
    expect(await store.listVerifiedGood(scopeB, binding.id)).toEqual([]);
  });
});
