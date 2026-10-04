import { describe, expect, it } from "vitest";
import { MetaMarketingClient, type MetaHttpRequest, type MetaHttpResponse, type MetaTransport } from "./client.js";

class RecordingTransport implements MetaTransport {
  readonly requests: MetaHttpRequest[] = [];
  constructor(private readonly responder: (req: MetaHttpRequest) => MetaHttpResponse) {}
  async send(req: MetaHttpRequest): Promise<MetaHttpResponse> {
    this.requests.push(req);
    return this.responder(req);
  }
}

function ok(body: unknown, headers: Record<string, string> = {}): MetaHttpResponse {
  return { status: 200, headers: { "x-fb-trace-id": "trace-1", ...headers }, body: JSON.stringify(body) };
}

describe("MetaMarketingClient (CONTRACT — deterministic transport, §59)", () => {
  it("sends the token as a Bearer header, never in the URL", async () => {
    const t = new RecordingTransport(() => ok({ id: "me-1", name: "Tester" }));
    const client = new MetaMarketingClient({ transport: t });
    await client.getMe("SECRET_TOKEN");
    const req = t.requests[0]!;
    expect(req.headers.authorization).toBe("Bearer SECRET_TOKEN");
    expect(req.url).not.toContain("SECRET_TOKEN");
    expect(req.url.startsWith("https://graph.facebook.com/v26.0/me")).toBe(true);
  });

  it("follows cursor pagination up to the item cap and captures fbtrace", async () => {
    let call = 0;
    const t = new RecordingTransport(() => {
      call += 1;
      if (call === 1) {
        return ok({ data: [{ id: "1" }, { id: "2" }], paging: { cursors: { after: "CUR2" }, next: "x" } });
      }
      return ok({ data: [{ id: "3" }], paging: {} });
    });
    const client = new MetaMarketingClient({ transport: t });
    const res = await client.listCampaigns("TOKEN", "act_123");
    expect(res.data.map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(res.fbtraceId).toBe("trace-1");
    // The second page request carries the `after` cursor.
    expect(t.requests[1]!.url).toContain("after=CUR2");
  });

  it("normalizes a Graph error body to a typed AppError", async () => {
    const t = new RecordingTransport(() => ({
      status: 400,
      headers: {},
      body: JSON.stringify({ error: { message: "bad token", code: 190, fbtrace_id: "A" } }),
    }));
    const client = new MetaMarketingClient({ transport: t });
    await expect(client.getCampaign("TOKEN", "555")).rejects.toMatchObject({ code: "CONNECTION_REVOKED" });
  });

  it("posts an allowlisted field map as a form body for mutations", async () => {
    const t = new RecordingTransport(() => ok({ id: "555", success: true }));
    const client = new MetaMarketingClient({ transport: t });
    await client.updateNode("TOKEN", "555", { status: "PAUSED" });
    const req = t.requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(req.body).toBe("status=PAUSED");
  });

  it("captures rate-limit usage headers", async () => {
    const t = new RecordingTransport(() =>
      ok({ data: [] }, { "x-app-usage": '{"call_count":10}' }),
    );
    const client = new MetaMarketingClient({ transport: t });
    const res = await client.listAdAccounts("TOKEN");
    expect(res.usage?.["x-app-usage"]).toBe('{"call_count":10}');
  });

  it("rejects a malformed ad account id before any network call", async () => {
    const t = new RecordingTransport(() => ok({ data: [] }));
    const client = new MetaMarketingClient({ transport: t });
    await expect(client.listCampaigns("TOKEN", "act_notanid")).rejects.toMatchObject({ code: "VALIDATION" });
    expect(t.requests).toHaveLength(0);
  });

  it("exchanges a short-lived token for a long-lived one", async () => {
    const t = new RecordingTransport((req) => {
      expect(req.url).toContain("grant_type=fb_exchange_token");
      return ok({ access_token: "LONG", expires_in: 5184000 });
    });
    const client = new MetaMarketingClient({ transport: t });
    const res = await client.exchangeForLongLivedToken("SHORT", "app", "secret");
    expect(res.accessToken).toBe("LONG");
    expect(res.expiresIn).toBe(5184000);
  });
});
