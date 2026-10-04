import { describe, expect, it } from "vitest";
import request from "supertest";
import type { ConnectionManager } from "@super-mcp/connections";
import type { SeoService } from "@super-mcp/seo";
import { ConnectionStatus } from "@super-mcp/core";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";
import type { PrincipalResolver } from "./principal.js";

const config: GatewayConfig = {
  port: 8788,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["seo.search_console.read"],
  auth: { enabled: false },
};

function fakeConnections(): ConnectionManager {
  return {
    beginConnection: async () => ({ authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?x=1", state: "st" }),
    completeConnection: async () => ({ id: "sc_123", status: ConnectionStatus.CONNECTED }),
    disconnect: async () => undefined,
  } as unknown as ConnectionManager;
}

function fakeService(): SeoService {
  return {
    listScConnections: async () => [{ connectionId: "sc_123", status: "CONNECTED", selectedProperty: "sc-domain:example.com" }],
    selectProperty: async () => ({ connectionId: "sc_123", selectedProperty: "sc-domain:example.com" }),
  } as unknown as SeoService;
}

const resolvePrincipal: PrincipalResolver = async () => ({ userId: "u1", organizationId: "o1", role: "MANAGER" });

function app() {
  return createApp({
    config,
    searchConsole: { service: fakeService(), connections: fakeConnections(), resolvePrincipal },
  });
}

describe("Search Console gateway endpoints (Phase 10)", () => {
  it("completes the OAuth callback (state-based, unauthenticated)", async () => {
    const res = await request(app()).get("/connections/google-search-console/callback").query({ code: "c", state: "st" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ connectionId: "sc_123", status: "CONNECTED" });
  });

  it("rejects a callback missing code/state", async () => {
    const res = await request(app()).get("/connections/google-search-console/callback").query({ state: "st" });
    expect(res.status).toBe(400);
  });

  it("requires authentication to begin a connection", async () => {
    const res = await request(app()).post("/connections/google-search-console/begin").send({});
    expect(res.status).toBe(401);
  });

  it("requires authentication to list connections", async () => {
    const res = await request(app()).get("/connections/google-search-console");
    expect(res.status).toBe(401);
  });
});
