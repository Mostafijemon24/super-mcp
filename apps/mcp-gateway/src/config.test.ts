import { afterEach, describe, expect, it } from "vitest";
import { loadGatewayConfig } from "./config.js";
import { assertGatewayMayListen } from "./shutdown.js";

const KEYS = [
  "AUTH_ISSUER",
  "AUTH_JWKS_URI",
  "AUTH_AUTHORIZATION_ENDPOINT",
  "AUTH_TOKEN_ENDPOINT",
  "AUTH_RESOURCE",
  "PUBLIC_BASE_URL",
  "MCP_GATEWAY_PORT",
] as const;

const configured = {
  AUTH_ISSUER: "https://tenant.example.auth0.com/",
  AUTH_JWKS_URI: "https://tenant.example.auth0.com/.well-known/jwks.json",
  AUTH_AUTHORIZATION_ENDPOINT: "https://tenant.example.auth0.com/authorize",
  AUTH_TOKEN_ENDPOINT: "https://tenant.example.auth0.com/oauth/token",
  AUTH_RESOURCE: "https://mcp.example.com/mcp",
  PUBLIC_BASE_URL: "https://mcp.example.com",
} as const;

describe("production authentication configuration", () => {
  const previous = new Map<string, string | undefined>();

  afterEach(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previous.clear();
  });

  function set(values: Record<string, string | undefined>): void {
    for (const key of KEYS) {
      if (!previous.has(key)) previous.set(key, process.env[key]);
    }
    for (const [key, value] of Object.entries(values)) {
      if (!previous.has(key)) previous.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  it("enables authentication only when issuer, jwks, authorize, and token are all set", () => {
    set(configured);
    const config = loadGatewayConfig();
    expect(config.auth.enabled).toBe(true);
    if (config.auth.enabled) {
      expect(config.auth.issuer).toBe(configured.AUTH_ISSUER);
      expect(config.auth.jwksUri).toBe(configured.AUTH_JWKS_URI);
      expect(config.auth.authorizationEndpoint).toBe(configured.AUTH_AUTHORIZATION_ENDPOINT);
      expect(config.auth.tokenEndpoint).toBe(configured.AUTH_TOKEN_ENDPOINT);
    }
    expect(config.resource).toBe(configured.AUTH_RESOURCE);
    expect(() => assertGatewayMayListen("production", config.auth.enabled)).not.toThrow();
  });

  it("fails closed when any required authorization endpoint is missing", () => {
    set({ ...configured, AUTH_JWKS_URI: undefined });
    const config = loadGatewayConfig();
    expect(config.auth.enabled).toBe(false);
    expect(() => assertGatewayMayListen("production", config.auth.enabled)).toThrow(
      /authorization server/,
    );
    expect(() => assertGatewayMayListen("staging", false)).toThrow(/authorization server/);
  });
});
