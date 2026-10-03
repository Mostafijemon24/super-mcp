import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer, runSelfTest } from "./mcp-server.js";
import type { GatewayConfig } from "./config.js";

const enabledConfig: GatewayConfig = {
  port: 8787,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["wordpress.read"],
  auth: {
    enabled: true,
    issuer: "https://auth.example.com/",
    jwksUri: "https://auth.example.com/jwks",
    authorizationEndpoint: "https://auth.example.com/authorize",
    tokenEndpoint: "https://auth.example.com/token",
  },
};

const disabledConfig: GatewayConfig = { ...enabledConfig, auth: { enabled: false } };

describe("runSelfTest", () => {
  it("passes when crypto works and auth is configured", () => {
    const result = runSelfTest(enabledConfig);
    expect(result.ok).toBe(true);
    expect(result.checks.find((c) => c.name === "crypto.envelope")?.status).toBe("PASS");
  });

  it("fails when auth is not configured", () => {
    const result = runSelfTest(disabledConfig);
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "auth.configured")?.status).toBe("FAIL");
  });
});

describe("MCP tool surface (in-memory client)", () => {
  async function connectClient(ctxClaims?: {
    subject: string;
    organizationId?: string;
    scopes: string[];
  }) {
    const server = buildMcpServer(
      enabledConfig,
      ctxClaims
        ? {
            claims: {
              subject: ctxClaims.subject,
              issuer: "https://auth.example.com/",
              audience: [enabledConfig.resource],
              scopes: ctxClaims.scopes,
              ...(ctxClaims.organizationId ? { organizationId: ctxClaims.organizationId } : {}),
              expiresAt: Math.floor(Date.now() / 1000) + 300,
              raw: {},
            },
          }
        : {},
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    return { client, server };
  }

  it("lists the system tools", async () => {
    const { client } = await connectClient();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain("system.version");
    expect(names).toContain("system.selfTest");
    expect(names).toContain("system.whoami");
  });

  it("runs system.selfTest", async () => {
    const { client } = await connectClient();
    const res = await client.callTool({ name: "system.selfTest", arguments: {} });
    const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(JSON.parse(text).ok).toBe(true);
  });

  it("reports authenticated identity via system.whoami", async () => {
    const { client } = await connectClient({
      subject: "user_1",
      organizationId: "org_1",
      scopes: ["wordpress.read"],
    });
    const res = await client.callTool({
      name: "system.whoami",
      arguments: { includeScopes: true },
    });
    const body = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(body).toMatchObject({
      authenticated: true,
      subject: "user_1",
      organizationId: "org_1",
      scopes: ["wordpress.read"],
    });
  });
});
