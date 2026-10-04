import { describe, expect, it } from "vitest";
import request from "supertest";
import type { ConnectionManager } from "@super-mcp/connections";
import type { MetaAdsService } from "@super-mcp/meta-ads";
import { ConnectionStatus } from "@super-mcp/core";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";
import type { PrincipalResolver } from "./principal.js";

const config: GatewayConfig = {
  port: 8787,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["metaads.account.read"],
  auth: { enabled: false },
};

function fakeConnections(): ConnectionManager {
  return {
    beginConnection: async () => ({ authorizationUrl: "https://www.facebook.com/v26.0/dialog/oauth?x=1", state: "st" }),
    completeConnection: async () => ({ id: "conn_meta", status: ConnectionStatus.CONNECTED }),
    disconnect: async () => undefined,
  } as unknown as ConnectionManager;
}

function fakeService(): MetaAdsService {
  return {
    listConnections: async () => [{ connectionId: "conn_meta", status: "CONNECTED" }],
    selectAdAccount: async () => ({ connectionId: "conn_meta", selectedAdAccountId: "111" }),
  } as unknown as MetaAdsService;
}

const resolvePrincipal: PrincipalResolver = async () => ({
  userId: "u1",
  organizationId: "o1",
  role: "MANAGER",
});

function app() {
  return createApp({
    config,
    metaAds: { service: fakeService(), connections: fakeConnections(), resolvePrincipal },
  });
}

describe("Meta Ads gateway endpoints", () => {
  it("completes the OAuth callback (state-based, unauthenticated)", async () => {
    const res = await request(app()).get("/connections/meta-ads/callback").query({ code: "c", state: "st" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ connectionId: "conn_meta", status: "CONNECTED" });
  });

  it("rejects a callback missing code/state", async () => {
    const res = await request(app()).get("/connections/meta-ads/callback").query({ code: "c" });
    expect(res.status).toBe(400);
  });

  it("requires authentication to begin a connection", async () => {
    const res = await request(app()).post("/connections/meta-ads/begin").send({});
    expect(res.status).toBe(401);
  });

  it("requires authentication to list connections", async () => {
    const res = await request(app()).get("/connections/meta-ads");
    expect(res.status).toBe(401);
  });
});
