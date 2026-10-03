import { describe, expect, it } from "vitest";
import { InMemoryNonceStore } from "./nonce-store.js";
import { signRequest, signResponse } from "./signer.js";
import { verifyRequest, verifyResponse } from "./verifier.js";

const SECRET = "connector-shared-secret-value-0123456789";
const CONN = "11111111-1111-1111-1111-111111111111";

describe("request signing round-trip", () => {
  it("verifies a correctly signed request", async () => {
    const signed = signRequest({
      secret: SECRET,
      connectionId: CONN,
      method: "POST",
      path: "/wp-json/super-mcp/v1/execute",
      body: { op: "health.check" },
    });
    const store = new InMemoryNonceStore();
    const result = await verifyRequest({
      secret: SECRET,
      method: "POST",
      path: "/wp-json/super-mcp/v1/execute",
      headers: signed.headers,
      rawBody: signed.rawBody,
      nonceStore: store,
    });
    expect(result.connectionId).toBe(CONN);
    expect(result.nonce).toBe(signed.nonce);
  });

  it("rejects a tampered body", async () => {
    const signed = signRequest({
      secret: SECRET,
      connectionId: CONN,
      method: "POST",
      path: "/x",
      body: { amount: 1 },
    });
    await expect(
      verifyRequest({
        secret: SECRET,
        method: "POST",
        path: "/x",
        headers: signed.headers,
        rawBody: JSON.stringify({ amount: 1000000 }),
        nonceStore: new InMemoryNonceStore(),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", details: { reason: "signature" } });
  });

  it("rejects a wrong secret", async () => {
    const signed = signRequest({ secret: SECRET, connectionId: CONN, method: "POST", path: "/x", body: {} });
    await expect(
      verifyRequest({
        secret: "a-different-secret-aaaaaaaaaaaaaaaaaaaaaa",
        method: "POST",
        path: "/x",
        headers: signed.headers,
        rawBody: signed.rawBody,
        nonceStore: new InMemoryNonceStore(),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects a path mismatch", async () => {
    const signed = signRequest({ secret: SECRET, connectionId: CONN, method: "POST", path: "/a", body: {} });
    await expect(
      verifyRequest({
        secret: SECRET,
        method: "POST",
        path: "/b",
        headers: signed.headers,
        rawBody: signed.rawBody,
        nonceStore: new InMemoryNonceStore(),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects an expired timestamp", async () => {
    const past = Date.now() - 10 * 60 * 1000;
    const signed = signRequest({ secret: SECRET, connectionId: CONN, method: "POST", path: "/x", body: {}, now: past });
    await expect(
      verifyRequest({
        secret: SECRET,
        method: "POST",
        path: "/x",
        headers: signed.headers,
        rawBody: signed.rawBody,
        nonceStore: new InMemoryNonceStore(),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED", details: { reason: "skew" } });
  });

  it("rejects a replayed nonce", async () => {
    const signed = signRequest({ secret: SECRET, connectionId: CONN, method: "POST", path: "/x", body: {} });
    const store = new InMemoryNonceStore();
    const args = {
      secret: SECRET,
      method: "POST",
      path: "/x",
      headers: signed.headers,
      rawBody: signed.rawBody,
      nonceStore: store,
    } as const;
    await verifyRequest(args);
    await expect(verifyRequest(args)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      details: { reason: "replay" },
    });
  });

  it("rejects a newer, unsupported protocol version deterministically", async () => {
    const signed = signRequest({ secret: SECRET, connectionId: CONN, method: "POST", path: "/x", body: {} });
    const headers = { ...signed.headers, "x-smcp-version": "99" };
    await expect(
      verifyRequest({
        secret: SECRET,
        method: "POST",
        path: "/x",
        headers,
        rawBody: signed.rawBody,
        nonceStore: new InMemoryNonceStore(),
      }),
    ).rejects.toMatchObject({ code: "PROTOCOL_VERSION_UNSUPPORTED" });
  });

  it("tells an older connector to upgrade", async () => {
    const signed = signRequest({ secret: SECRET, connectionId: CONN, method: "POST", path: "/x", body: {} });
    const headers = { ...signed.headers, "x-smcp-version": "0" };
    await expect(
      verifyRequest({
        secret: SECRET,
        method: "POST",
        path: "/x",
        headers,
        rawBody: signed.rawBody,
        nonceStore: new InMemoryNonceStore(),
      }),
    ).rejects.toMatchObject({ code: "CONNECTOR_UPGRADE_REQUIRED" });
  });
});

describe("response signing round-trip", () => {
  it("verifies a response bound to the request nonce", () => {
    const requestNonce = "req-nonce-abc";
    const signed = signResponse({
      secret: SECRET,
      connectionId: CONN,
      requestNonce,
      status: 200,
      body: { ok: true },
    });
    expect(() =>
      verifyResponse({
        secret: SECRET,
        connectionId: CONN,
        requestNonce,
        status: 200,
        headers: signed.headers,
        rawBody: signed.rawBody,
      }),
    ).not.toThrow();
  });

  it("rejects a response replayed against a different request nonce", () => {
    const signed = signResponse({
      secret: SECRET,
      connectionId: CONN,
      requestNonce: "nonce-1",
      status: 200,
      body: { ok: true },
    });
    expect(() =>
      verifyResponse({
        secret: SECRET,
        connectionId: CONN,
        requestNonce: "nonce-2",
        status: 200,
        headers: signed.headers,
        rawBody: signed.rawBody,
      }),
    ).toThrow();
  });

  it("rejects a response with mismatched connection id", () => {
    const signed = signResponse({
      secret: SECRET,
      connectionId: CONN,
      requestNonce: "n",
      status: 200,
      body: {},
    });
    expect(() =>
      verifyResponse({
        secret: SECRET,
        connectionId: "22222222-2222-2222-2222-222222222222",
        requestNonce: "n",
        status: 200,
        headers: signed.headers,
        rawBody: signed.rawBody,
      }),
    ).toThrow();
  });
});
