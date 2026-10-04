import { describe, expect, it } from "vitest";
import request from "supertest";
import type { ConnectionManager } from "@super-mcp/connections";
import type { AwsService } from "@super-mcp/aws";
import type { CloudflareService } from "@super-mcp/cloudflare";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";
import type { PrincipalResolver } from "./principal.js";

const config: GatewayConfig = {
  port: 8787,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["aws.accounts.read"],
  auth: { enabled: false },
};
const resolvePrincipal: PrincipalResolver = async () => ({ userId: "u1", organizationId: "o1", role: "MANAGER" });

function app() {
  return createApp({
    config,
    aws: {
      service: { listConnections: async () => [] } as unknown as AwsService,
      connections: {} as ConnectionManager,
      resolvePrincipal,
    },
    cloudflare: {
      service: { listConnections: async () => [] } as unknown as CloudflareService,
      connections: {} as ConnectionManager,
      resolvePrincipal,
    },
  });
}

describe("cloud gateway endpoints", () => {
  it("requires authentication to begin an AWS or Cloudflare connection", async () => {
    expect((await request(app()).post("/connections/aws/begin").send({})).status).toBe(401);
    expect((await request(app()).post("/connections/cloudflare/begin").send({})).status).toBe(401);
  });

  it("does not accept cloud secrets on the query string", async () => {
    const aws = await request(app()).get("/connections/aws/callback").query({ roleArn: "arn:aws:iam::123456789012:role/X", token: "secret" });
    const cf = await request(app()).get("/connections/cloudflare/callback").query({ token: "cfat_secret" });
    expect(aws.status).toBe(400);
    expect(cf.status).toBe(400);
    expect(JSON.stringify(aws.body)).not.toContain("secret");
    expect(JSON.stringify(cf.body)).not.toContain("cfat_secret");
  });
});
