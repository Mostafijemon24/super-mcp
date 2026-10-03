import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";

const baseConfig: GatewayConfig = {
  port: 8787,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["wordpress.read", "wordpress.write"],
  auth: {
    enabled: true,
    issuer: "https://auth.example.com/",
    jwksUri: "https://auth.example.com/.well-known/jwks.json",
    authorizationEndpoint: "https://auth.example.com/authorize",
    tokenEndpoint: "https://auth.example.com/token",
  },
};

describe("gateway HTTP surface", () => {
  const app = createApp({ config: baseConfig });

  it("serves health", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("serves protected resource metadata", async () => {
    const res = await request(app).get("/.well-known/oauth-protected-resource");
    expect(res.status).toBe(200);
    expect(res.body.resource).toBe("https://mcp.example.com/mcp");
    expect(res.body.authorization_servers).toContain("https://auth.example.com/");
    expect(res.body.scopes_supported).toContain("wordpress.read");
  });

  it("serves authorization server metadata (OAuth 2.1, no implicit)", async () => {
    const res = await request(app).get("/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    expect(res.body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(res.body.grant_types_supported).not.toContain("implicit");
  });

  it("rejects unauthenticated /mcp with a discovery challenge", async () => {
    const res = await request(app)
      .post("/mcp")
      .send({ jsonrpc: "2.0", method: "tools/list", id: 1 });
    expect(res.status).toBe(401);
    const challenge = res.headers["www-authenticate"];
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"',
    );
  });

  it("rejects an invalid bearer token with 401", async () => {
    const res = await request(app)
      .post("/mcp")
      .set("authorization", "Bearer not-a-real-token")
      .send({ jsonrpc: "2.0", method: "tools/list", id: 1 });
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("error=");
  });
});
