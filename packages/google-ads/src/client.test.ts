import { describe, expect, it } from "vitest";
import { GoogleAdsClient, type GoogleAdsHttpRequest, type GoogleAdsHttpResponse, type GoogleAdsTransport } from "./client.js";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): GoogleAdsHttpResponse {
  return { status, headers, body: JSON.stringify(body) };
}

class RecordingTransport implements GoogleAdsTransport {
  last?: GoogleAdsHttpRequest;
  constructor(private readonly responder: (req: GoogleAdsHttpRequest) => GoogleAdsHttpResponse) {}
  async send(req: GoogleAdsHttpRequest): Promise<GoogleAdsHttpResponse> {
    this.last = req;
    return this.responder(req);
  }
}

function clientWith(responder: (req: GoogleAdsHttpRequest) => GoogleAdsHttpResponse) {
  const transport = new RecordingTransport(responder);
  const client = new GoogleAdsClient({ developerToken: "dev-token-xyz", transport, apiVersion: "v25" });
  return { client, transport };
}

// CONTRACT — request building, headers, request-id capture, error normalization
describe("GoogleAdsClient", () => {
  it("requires a developer token", () => {
    expect(() => new GoogleAdsClient({ developerToken: "" })).toThrow();
  });

  it("calls the pinned-version accessible-customers endpoint", async () => {
    const { client, transport } = clientWith(() => jsonResponse(200, { resourceNames: ["customers/1"] }));
    const res = await client.listAccessibleCustomers("tok");
    expect(res.data).toMatchObject({ resourceNames: ["customers/1"] });
    expect(transport.last?.url).toBe("https://googleads.googleapis.com/v25/customers:listAccessibleCustomers");
    expect(transport.last?.headers["developer-token"]).toBe("dev-token-xyz");
    expect(transport.last?.headers.authorization).toBe("Bearer tok");
  });

  it("sends the login-customer-id header and captures the request-id", async () => {
    const { client, transport } = clientWith(() =>
      jsonResponse(200, { results: [] }, { "request-id": "req-77" }),
    );
    const res = await client.search(
      { accessToken: "tok", customerId: "222", loginCustomerId: "100" },
      "SELECT campaign.id FROM campaign",
    );
    expect(res.requestId).toBe("req-77");
    expect(transport.last?.headers["login-customer-id"]).toBe("100");
    expect(transport.last?.url).toContain("/customers/222/googleAds:search");
  });

  it("normalizes a quota error to RATE_LIMITED", async () => {
    const { client } = clientWith(() =>
      jsonResponse(429, {
        error: { code: 429, message: "quota", details: [{ errors: [{ errorCode: { quotaError: "X" }, message: "quota exceeded" }] }] },
      }),
    );
    await expect(
      client.search({ accessToken: "t", customerId: "1" }, "SELECT campaign.id FROM campaign"),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("rejects a malformed customer id before any network call", async () => {
    const { client } = clientWith(() => jsonResponse(200, {}));
    await expect(
      client.search({ accessToken: "t", customerId: "abc" }, "SELECT campaign.id FROM campaign"),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
