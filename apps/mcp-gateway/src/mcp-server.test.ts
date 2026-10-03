import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Principal } from "@super-mcp/authorization";
import {
  ProviderRegistry,
  ToolCategory,
  ToolExecutor,
  ToolRiskLevel,
  ToolStatus,
  type ToolRegistry,
} from "@super-mcp/registry";
import { buildMcpServer, createSystemRegistry, runSelfTest } from "./mcp-server.js";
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

const owner: Principal = { userId: "u1", organizationId: "org_1", role: "OWNER" };
const viewer: Principal = { userId: "u2", organizationId: "org_1", role: "VIEWER" };

function addWebsiteTool(registry: ToolRegistry) {
  registry.registerTool({
    id: "website.repair",
    name: "Website Repair",
    version: "1.0.0",
    description: "Repair a website.",
    category: ToolCategory.WEBSITE,
    inputSchema: z.object({ url: z.string().url() }),
    riskLevel: ToolRiskLevel.MEDIUM,
    permissions: ["website.write"],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: true,
    supportsVerification: false,
    status: ToolStatus.ACTIVE,
    handler: async (input) => ({ repaired: input.url }),
  });
}

async function connect(config: GatewayConfig, principal: Principal, registry?: ToolRegistry) {
  const reg = registry ?? createSystemRegistry(config);
  const executor = new ToolExecutor({ registry: reg, providers: new ProviderRegistry() });
  const server = buildMcpServer(config, {
    registry: reg,
    executor,
    ctx: {
      principal,
      claims: {
        subject: principal.userId,
        issuer: "https://auth.example.com/",
        audience: [config.resource],
        scopes: ["wordpress.read"],
        organizationId: principal.organizationId,
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        raw: {},
      },
    },
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([client.connect(ct), server.connect(st)]);
  return client;
}

describe("runSelfTest", () => {
  it("passes with crypto + configured auth; fails without auth", () => {
    expect(runSelfTest(enabledConfig).ok).toBe(true);
    expect(runSelfTest(disabledConfig).ok).toBe(false);
  });
});

describe("registry-driven MCP surface", () => {
  it("lists system tools generated from the registry (§62)", async () => {
    const client = await connect(enabledConfig, owner);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["system.version", "system.selfTest", "system.whoami"]));
  });

  it("runs system.selfTest through the executor", async () => {
    const client = await connect(enabledConfig, owner);
    const res = await client.callTool({ name: "system.selfTest", arguments: {} });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(JSON.parse(text).ok).toBe(true);
  });

  it("reports identity + role via system.whoami", async () => {
    const client = await connect(enabledConfig, owner);
    const res = await client.callTool({ name: "system.whoami", arguments: { includeScopes: true } });
    const body = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(body).toMatchObject({ subject: "u1", organizationId: "org_1", role: "OWNER", scopes: ["wordpress.read"] });
  });

  it("hides tools the principal lacks permission for (§63)", async () => {
    const regOwner = createSystemRegistry(enabledConfig);
    addWebsiteTool(regOwner);
    const ownerClient = await connect(enabledConfig, owner, regOwner);
    expect((await ownerClient.listTools()).tools.map((t) => t.name)).toContain("website.repair");

    const regViewer = createSystemRegistry(enabledConfig);
    addWebsiteTool(regViewer);
    const viewerClient = await connect(enabledConfig, viewer, regViewer);
    expect((await viewerClient.listTools()).tools.map((t) => t.name)).not.toContain("website.repair");
  });

  it("routes tools/call through the executor and surfaces typed errors", async () => {
    // A HIGH-risk tool trips the executor's approval gate (valid input passes the
    // SDK's own schema check, so the error originates from OUR executor pipeline).
    const reg = createSystemRegistry(enabledConfig);
    reg.registerTool({
      id: "ads.launch",
      name: "Launch Ads",
      version: "1.0.0",
      description: "Launch an ad campaign.",
      category: ToolCategory.ADS,
      inputSchema: z.object({ budget: z.number() }),
      riskLevel: ToolRiskLevel.HIGH,
      permissions: [],
      requiresApproval: true,
      isIdempotent: false,
      supportsRollback: false,
      supportsVerification: false,
      status: ToolStatus.ACTIVE,
      handler: async () => ({ launched: true }),
    });
    const client = await connect(enabledConfig, owner, reg);
    const res = await client.callTool({ name: "ads.launch", arguments: { budget: 100 } });
    expect(res.isError).toBe(true);
    const body = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(body.error).toBe("APPROVAL_REQUIRED");
  });
});
