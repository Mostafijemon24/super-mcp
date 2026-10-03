import { describe, expect, it } from "vitest";
import request from "supertest";
import type { ConnectionManager } from "@super-mcp/connections";
import type { GoogleAdsService } from "@super-mcp/google-ads";
import { ConnectionStatus } from "@super-mcp/core";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";
import type { PrincipalResolver } from "./principal.js";

const config: GatewayConfig = {
  port: 8787,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["googleads.account.read"],
  auth: { enabled: false },
};

function fakeConnections(): ConnectionManager {
  return {
    beginConnection: async () => ({ authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?x=1", state: "st" }),
    completeConnection: async () => ({ id: "conn_123", status: ConnectionStatus.CONNECTED }),
    disconnect: async () => undefined,
  } as unknown as ConnectionManager;
}

function fakeService(): GoogleAdsService {
  return {
    listConnections: async () => [{ connectionId: "conn_123", status: "CONNECTED" }],
    selectCustomer: async () => ({ connectionId: "conn_123", selectedCustomerId: "200" }),
  } as unknown as GoogleAdsService;
}

const resolvePrincipal: PrincipalResolver = async () => ({
  userId: "u1",
  organizationId: "o1",
  role: "MANAGER",
});

function app() {
  return createApp({
    config,
    googleAds: { service: fakeService(), connections: fakeConnections(), resolvePrincipal },
  });
}

describe("Google Ads gateway endpoints", () => {
  it("completes the OAuth callback (state-based, unauthenticated)", async () => {
    const res = await request(app()).get("/connections/google-ads/callback").query({ code: "c", state: "st" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ connectionId: "conn_123", status: "CONNECTED" });
  });

  it("rejects a callback missing code/state", async () => {
    const res = await request(app()).get("/connections/google-ads/callback").query({ code: "c" });
    expect(res.status).toBe(400);
  });

  it("requires authentication to begin a connection", async () => {
    const res = await request(app()).post("/connections/google-ads/begin").send({});
    expect(res.status).toBe(401);
  });

  it("requires authentication to list connections", async () => {
    const res = await request(app()).get("/connections/google-ads");
    expect(res.status).toBe(401);
  });
});
