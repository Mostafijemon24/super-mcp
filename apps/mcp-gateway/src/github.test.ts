import { describe, expect, it } from "vitest";
import request from "supertest";
import type { ConnectionManager } from "@super-mcp/connections";
import type { GitHubService } from "@super-mcp/github";
import { ConnectionStatus } from "@super-mcp/core";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";
import type { PrincipalResolver } from "./principal.js";

const config: GatewayConfig = {
  port: 8787,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["github.repositories.read"],
  auth: { enabled: false },
};

function fakeConnections(): ConnectionManager {
  return {
    beginConnection: async () => ({ authorizationUrl: "https://github.com/apps/super-mcp/installations/new?state=st", state: "st" }),
    completeConnection: async () => ({ id: "conn_gh", status: ConnectionStatus.CONNECTED }),
    disconnect: async () => undefined,
  } as unknown as ConnectionManager;
}

function fakeService(): GitHubService {
  return {
    listConnections: async () => [{ connectionId: "conn_gh", status: "CONNECTED", login: "acme" }],
  } as unknown as GitHubService;
}

const resolvePrincipal: PrincipalResolver = async () => ({
  userId: "u1",
  organizationId: "o1",
  role: "MANAGER",
});

function app() {
  return createApp({
    config,
    github: { service: fakeService(), connections: fakeConnections(), resolvePrincipal },
  });
}

describe("GitHub gateway endpoints", () => {
  it("completes the installation callback (installation_id + state, unauthenticated)", async () => {
    const res = await request(app()).get("/connections/github/callback").query({ installation_id: "42", state: "st" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ connectionId: "conn_gh", status: "CONNECTED" });
  });

  it("rejects a callback missing installation_id", async () => {
    const res = await request(app()).get("/connections/github/callback").query({ state: "st" });
    expect(res.status).toBe(400);
  });

  it("requires authentication to begin a connection", async () => {
    const res = await request(app()).post("/connections/github/begin").send({});
    expect(res.status).toBe(401);
  });

  it("requires authentication to list connections", async () => {
    const res = await request(app()).get("/connections/github");
    expect(res.status).toBe(401);
  });
});
