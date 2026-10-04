import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { Database, migrationsDir, runMigrations } from "@super-mcp/database";
import { EnvelopeCipher } from "@super-mcp/security";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";
import { createReadinessProbe } from "./readiness.js";

const OWNER_URL = process.env.TEST_MIGRATION_DATABASE_URL ?? "postgres://supermcp_owner:supermcp_owner@localhost:5432/supermcp_test";
const APP_URL = process.env.TEST_DATABASE_URL ?? "postgres://supermcp_app:supermcp_app@localhost:5432/supermcp_test";

async function postgresAvailable(): Promise<boolean> {
  const db = new Database(OWNER_URL, { connectionTimeoutMillis: 1500 });
  try {
    await db.query("SELECT 1 AS ok");
    await db.close();
    return true;
  } catch {
    await db.close().catch(() => undefined);
    return false;
  }
}

const available = await postgresAvailable();
const suite = available ? describe : describe.skip;

suite("gateway production simulation", () => {
  it("serves health and a real readiness check", async () => {
    await runMigrations(OWNER_URL, migrationsDir());
    const database = new Database(APP_URL);
    const key = EnvelopeCipher.generateMasterKey();
    const config: GatewayConfig = {
      port: 0,
      publicBaseUrl: "http://127.0.0.1:8787",
      resource: "http://127.0.0.1:8787/mcp",
      supportedScopes: ["wordpress.read"],
      auth: {
        enabled: true,
        issuer: "https://auth.example.com/",
        jwksUri: "https://auth.example.com/.well-known/jwks.json",
        authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: "https://auth.example.com/oauth/token",
      },
    };
    const app = createApp({
      config,
      readiness: createReadinessProbe({ authEnabled: true, encryptionKey: key, database }),
    });
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      const ready = await fetch(`http://127.0.0.1:${port}/ready`);
      const body = await ready.json() as { authEnabled: boolean; status: string };
      expect(health.status).toBe(200);
      expect(ready.status).toBe(200);
      expect(body.status).toBe("ready");
      expect(body.authEnabled).toBe(true);
    } finally {
      server.close();
      await database.close();
    }
  });
});
