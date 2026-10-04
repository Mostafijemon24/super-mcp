import { describe, expect, it } from "vitest";
import { CloudflareApiClient, type CloudflareHttpRequest, type CloudflareTransport } from "./client.js";
import { parseCloudflareRateLimit } from "./errors.js";

function transport(handler: (req: CloudflareHttpRequest, calls: CloudflareHttpRequest[]) => { status: number; body: string; headers?: Record<string, string> }): {
  client: CloudflareApiClient;
  calls: CloudflareHttpRequest[];
} {
  const calls: CloudflareHttpRequest[] = [];
  const fake: CloudflareTransport = {
    async send(req) {
      calls.push(req);
      const res = handler(req, calls);
      return { status: res.status, headers: res.headers ?? {}, body: res.body };
    },
  };
  return { client: new CloudflareApiClient({ transport: fake, maxPages: 1, maxItems: 2 }), calls };
}

describe("Cloudflare API client", () => {
  it("calls only api.cloudflare.com with a bearer token and no global API key", async () => {
    const { client, calls } = transport(() => ({ status: 200, body: JSON.stringify({ result: { status: "active" } }), headers: { "cf-ray": "ray1" } }));
    const verified = await client.verifyToken("cfat_0123456789abcdefTOKENVALUE");
    expect(verified.status).toBe("active");
    expect(calls[0]?.url.startsWith("https://api.cloudflare.com/client/v4/user/tokens/verify")).toBe(true);
    expect(calls[0]?.headers.authorization).toContain("Bearer ");
    expect(calls[0]?.headers["x-auth-key"]).toBeUndefined();
    expect(calls[0]?.headers["x-auth-email"]).toBeUndefined();
  });

  it("does not retry HTTP 429 and parses rate-limit headers", async () => {
    const { client, calls } = transport(() => ({ status: 429, body: "{}", headers: { "retry-after": "3", ratelimit: "default;r=0;t=30" } }));
    await expect(client.listAccounts("cfat_0123456789abcdefTOKENVALUE")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(calls).toHaveLength(1);
    expect(parseCloudflareRateLimit({ "retry-after": "3", ratelimit: "default;r=0;t=30" })).toMatchObject({ remaining: 0, retryAfterSeconds: 3 });
  });

  it("stops at the page cap", async () => {
    const { client, calls } = transport(() => ({
      status: 200,
      body: JSON.stringify({ result: [{ id: "a", name: "one" }, { id: "b", name: "two" }], result_info: { total_pages: 5 } }),
    }));
    const accounts = await client.listAccounts("cfat_0123456789abcdefTOKENVALUE");
    expect(accounts).toHaveLength(2);
    expect(calls).toHaveLength(1);
  });

  it("rejects an endpoint override and does not download worker source", async () => {
    expect(() => new CloudflareApiClient({ endpoint: "https://evil.example" })).toThrow(/endpoint cannot be overridden/u);
    const { client, calls } = transport(() => ({
      status: 200,
      body: JSON.stringify({ result: [{ id: "w1", name: "api" }] }),
    }));
    await client.listWorkers("cfat_0123456789abcdefTOKENVALUE", "a".repeat(32));
    expect(calls[0]?.url).toContain("/workers/scripts?");
    expect(calls[0]?.url).not.toContain("/workers/scripts/api");
  });
});
