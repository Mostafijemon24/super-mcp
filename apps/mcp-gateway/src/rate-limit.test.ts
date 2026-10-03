import { describe, expect, it } from "vitest";
import request from "supertest";
import { Errors } from "@super-mcp/core";
import type { WordPressService } from "@super-mcp/wordpress";
import { createApp } from "./app.js";
import type { GatewayConfig } from "./config.js";
import {
  ConnectorRateLimit,
  FailureThrottle,
  FixedWindowRateLimiter,
} from "./rate-limit.js";

const config: GatewayConfig = {
  port: 8787,
  publicBaseUrl: "https://mcp.example.com",
  resource: "https://mcp.example.com/mcp",
  supportedScopes: ["wordpress.read"],
  auth: { enabled: false },
};

describe("FixedWindowRateLimiter", () => {
  it("allows up to the limit then blocks with a retry-after", () => {
    const rl = new FixedWindowRateLimiter(2, 60_000);
    const t0 = 1_000_000;
    expect(rl.take("ip", t0).allowed).toBe(true);
    expect(rl.take("ip", t0).allowed).toBe(true);
    const third = rl.take("ip", t0);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("resets after the window elapses", () => {
    const rl = new FixedWindowRateLimiter(1, 1_000);
    const t0 = 1_000_000;
    expect(rl.take("ip", t0).allowed).toBe(true);
    expect(rl.take("ip", t0).allowed).toBe(false);
    expect(rl.take("ip", t0 + 1_001).allowed).toBe(true);
  });

  it("scopes limits per key", () => {
    const rl = new FixedWindowRateLimiter(1, 60_000);
    const t0 = 1_000_000;
    expect(rl.take("a", t0).allowed).toBe(true);
    expect(rl.take("b", t0).allowed).toBe(true);
    expect(rl.take("a", t0).allowed).toBe(false);
  });
});

describe("FailureThrottle", () => {
  it("blocks after the threshold and clears on reset", () => {
    const ft = new FailureThrottle(2, 60_000, 30_000);
    const t0 = 1_000_000;
    expect(ft.blockedFor("ip", t0)).toBe(0);
    ft.record("ip", t0);
    expect(ft.blockedFor("ip", t0)).toBe(0);
    ft.record("ip", t0);
    expect(ft.blockedFor("ip", t0)).toBeGreaterThan(0);
    ft.reset("ip");
    expect(ft.blockedFor("ip", t0)).toBe(0);
  });
});

function okService(): WordPressService {
  return {
    completePairing: async () => ({
      connectionId: "c",
      secret: "s",
      protocolVersion: "1",
      scopes: [],
      capabilities: [],
    }),
    handleHeartbeat: async () => ({ ok: true as const }),
  } as unknown as WordPressService;
}

function failingService(): WordPressService {
  return {
    completePairing: async () => {
      throw Errors.unauthorized("bad token");
    },
    handleHeartbeat: async () => ({ ok: true as const }),
  } as unknown as WordPressService;
}

describe("connector endpoint rate limiting", () => {
  it("429s pairing once the per-IP request limit is exceeded", async () => {
    const connectorRateLimit: ConnectorRateLimit = {
      pairing: new FixedWindowRateLimiter(2, 60_000),
      pairingFailures: new FailureThrottle(100, 60_000, 60_000),
      heartbeat: new FixedWindowRateLimiter(100, 60_000),
    };
    const app = createApp({ config, wordpress: { service: okService() }, connectorRateLimit });

    const payload = { token: "smcp_pair_x", site: { connectorVersion: "1.0.0" } };
    expect((await request(app).post("/connector/v1/pair").send(payload)).status).toBe(200);
    expect((await request(app).post("/connector/v1/pair").send(payload)).status).toBe(200);
    const blocked = await request(app).post("/connector/v1/pair").send(payload);
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(blocked.body.code).toBe("RATE_LIMITED");
  });

  it("throttles repeated failed pairing attempts", async () => {
    const connectorRateLimit: ConnectorRateLimit = {
      pairing: new FixedWindowRateLimiter(100, 60_000),
      pairingFailures: new FailureThrottle(2, 60_000, 60_000),
      heartbeat: new FixedWindowRateLimiter(100, 60_000),
    };
    const app = createApp({ config, wordpress: { service: failingService() }, connectorRateLimit });
    const payload = { token: "smcp_pair_bad", site: { connectorVersion: "1.0.0" } };

    expect((await request(app).post("/connector/v1/pair").send(payload)).status).toBe(403);
    expect((await request(app).post("/connector/v1/pair").send(payload)).status).toBe(403);
    // Threshold reached → now blocked at the edge.
    const blocked = await request(app).post("/connector/v1/pair").send(payload);
    expect(blocked.status).toBe(429);
  });

  it("429s heartbeat once the per-connection limit is exceeded", async () => {
    const connectorRateLimit: ConnectorRateLimit = {
      pairing: new FixedWindowRateLimiter(100, 60_000),
      pairingFailures: new FailureThrottle(100, 60_000, 60_000),
      heartbeat: new FixedWindowRateLimiter(1, 60_000),
    };
    const app = createApp({ config, wordpress: { service: okService() }, connectorRateLimit });
    const conn = "11111111-1111-1111-1111-111111111111";
    const first = await request(app).post("/connector/v1/heartbeat").set("x-smcp-connection", conn).send({});
    expect(first.status).toBe(200);
    const second = await request(app).post("/connector/v1/heartbeat").set("x-smcp-connection", conn).send({});
    expect(second.status).toBe(429);
  });
});
