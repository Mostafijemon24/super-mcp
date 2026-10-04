import { describe, expect, it } from "vitest";
import { assertOidcDiscoveryMatches, assertPublicJwks } from "./oidc-discovery.js";

const expected = {
  issuer: "https://tenant.example.auth0.com/",
  authorizationEndpoint: "https://tenant.example.auth0.com/authorize",
  tokenEndpoint: "https://tenant.example.auth0.com/oauth/token",
  jwksUri: "https://tenant.example.auth0.com/.well-known/jwks.json",
};

describe("OIDC discovery comparison", () => {
  it("accepts an exact match", () => {
    expect(() =>
      assertOidcDiscoveryMatches(expected, {
        issuer: expected.issuer,
        authorization_endpoint: expected.authorizationEndpoint,
        token_endpoint: expected.tokenEndpoint,
        jwks_uri: expected.jwksUri,
      }),
    ).not.toThrow();
  });

  it("rejects a trailing-slash or endpoint mismatch without echoing values", () => {
    expect(() =>
      assertOidcDiscoveryMatches(expected, {
        issuer: "https://tenant.example.auth0.com",
        authorization_endpoint: expected.authorizationEndpoint,
        token_endpoint: expected.tokenEndpoint,
        jwks_uri: expected.jwksUri,
      }),
    ).toThrow(/AUTH_CONFIGURATION_MISMATCH/);
  });
});

describe("public JWKS", () => {
  const publicKey = {
    kty: "RSA",
    use: "sig",
    kid: "key-1",
    alg: "RS256",
    n: "modulus",
    e: "AQAB",
  };

  it("accepts a public signature key", () => {
    expect(() => assertPublicJwks({ keys: [publicKey] })).not.toThrow();
  });

  it("rejects an empty set, a symmetric key, and private material", () => {
    expect(() => assertPublicJwks({ keys: [] })).toThrow(/no keys/);
    expect(() => assertPublicJwks({ keys: [{ ...publicKey, kty: "oct", k: "secret" }] })).toThrow(
      /public signature key/,
    );
    expect(() => assertPublicJwks({ keys: [{ ...publicKey, d: "private" }] })).toThrow(
      /private key material/,
    );
  });
});
