import { describe, expect, it } from "vitest";
import { ReferenceConnector } from "@super-mcp/wordpress-reference";
import { WordPressConnectorClient, type ConnectorTransport } from "./connector-client.js";

const SECRET = "shared-secret-value-aaaaaaaaaaaaaaaaaaaaaa";
const CONN = "33333333-3333-3333-3333-333333333333";

const failTransport: ConnectorTransport = {
  send: () => {
    throw new Error("transport must not be called when SSRF blocks the URL");
  },
};

describe("WordPressConnectorClient security", () => {
  it("blocks SSRF to cloud metadata address before any request", async () => {
    const client = new WordPressConnectorClient({ transport: failTransport });
    await expect(
      client.call({ connectionId: CONN, siteUrl: "https://169.254.169.254", secret: SECRET, op: "site.info" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("blocks plain http by default", async () => {
    const client = new WordPressConnectorClient({ transport: failTransport });
    await expect(
      client.call({ connectionId: CONN, siteUrl: "http://ref.example.com", secret: SECRET, op: "site.info" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("accepts a signed, verifiable response from the reference connector", async () => {
    const connector = new ReferenceConnector({ secret: SECRET, connectionId: CONN, siteUrl: "https://ref.example.com" });
    const client = new WordPressConnectorClient({
      transport: { send: connector.send },
      ssrf: { allowHosts: ["ref.example.com"] },
    });
    const info = (await client.call({
      connectionId: CONN,
      siteUrl: "https://ref.example.com",
      secret: SECRET,
      op: "site.info",
    })) as { siteUrl: string };
    expect(info.siteUrl).toBe("https://ref.example.com");
  });

  it("rejects a tampered connector response body (signature mismatch)", async () => {
    const connector = new ReferenceConnector({ secret: SECRET, connectionId: CONN, siteUrl: "https://ref.example.com" });
    const tampering: ConnectorTransport = {
      async send(req) {
        const res = await connector.send(req);
        // Flip the body after the connector signed it.
        return { ...res, body: res.body.replace("ref.example.com", "evil.example.com") };
      },
    };
    const client = new WordPressConnectorClient({
      transport: tampering,
      ssrf: { allowHosts: ["ref.example.com"] },
    });
    await expect(
      client.call({ connectionId: CONN, siteUrl: "https://ref.example.com", secret: SECRET, op: "site.info" }),
    ).rejects.toMatchObject({ code: "REMOTE_ERROR" });
  });

  it("rejects an unsigned response", async () => {
    const unsigned: ConnectorTransport = {
      async send() {
        return { status: 200, headers: {}, body: JSON.stringify({ ok: true, data: {} }) };
      },
    };
    const client = new WordPressConnectorClient({
      transport: unsigned,
      ssrf: { allowHosts: ["ref.example.com"] },
    });
    await expect(
      client.call({ connectionId: CONN, siteUrl: "https://ref.example.com", secret: SECRET, op: "site.info" }),
    ).rejects.toMatchObject({ code: "REMOTE_ERROR" });
  });
});
