import { describe, expect, it } from "vitest";
import { SignJWT, generateKeyPair } from "jose";
import {
  TokenVerifier,
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  buildWwwAuthenticate,
  codeChallengeS256,
  createPkcePair,
  requireScopes,
  verifyPkce,
} from "./index.js";

describe("PKCE", () => {
  it("creates an S256 pair that verifies", () => {
    const pair = createPkcePair();
    expect(pair.codeChallengeMethod).toBe("S256");
    expect(pair.codeChallenge).toBe(codeChallengeS256(pair.codeVerifier));
    expect(verifyPkce(pair.codeVerifier, pair.codeChallenge)).toBe(true);
  });

  it("rejects a mismatched verifier", () => {
    const pair = createPkcePair();
    expect(verifyPkce("wrong-verifier", pair.codeChallenge)).toBe(false);
  });
});

describe("metadata", () => {
  it("builds protected resource metadata", () => {
    const m = buildProtectedResourceMetadata({
      resource: "https://mcp.example.com/mcp",
      authorizationServers: ["https://auth.example.com/"],
      scopesSupported: ["wordpress.read"],
    });
    expect(m.resource).toBe("https://mcp.example.com/mcp");
    expect(m.authorization_servers).toContain("https://auth.example.com/");
    expect(m.bearer_methods_supported).toEqual(["header"]);
  });

  it("builds OAuth 2.1 auth server metadata without implicit grant", () => {
    const m = buildAuthorizationServerMetadata({
      issuer: "https://auth.example.com/",
      authorizationEndpoint: "https://auth.example.com/authorize",
      tokenEndpoint: "https://auth.example.com/token",
      jwksUri: "https://auth.example.com/jwks",
    });
    expect(m.response_types_supported).toEqual(["code"]);
    expect(m.grant_types_supported).not.toContain("implicit");
    expect(m.code_challenge_methods_supported).toEqual(["S256"]);
  });
});

describe("WWW-Authenticate challenge", () => {
  it("embeds resource metadata URL and scope hint", () => {
    const header = buildWwwAuthenticate({
      resourceMetadataUrl: "https://mcp.example.com/.well-known/oauth-protected-resource",
      error: "insufficient_scope",
      requiredScopes: ["google.ads.write"],
    });
    expect(header).toContain('resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"');
    expect(header).toContain('error="insufficient_scope"');
    expect(header).toContain('scope="google.ads.write"');
  });
});

describe("TokenVerifier", () => {
  const issuer = "https://auth.example.com/";
  const resource = "https://mcp.example.com/mcp";

  async function makeToken(overrides: Record<string, unknown> = {}) {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const token = await new SignJWT({
      scope: "wordpress.read wordpress.write",
      organization_id: "org_123",
      account_id: "acct_abc",
      ...overrides,
    })
      .setProtectedHeader({ alg: "RS256" })
      .setSubject("user_1")
      .setIssuer(issuer)
      .setAudience(resource)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    return { token, publicKey };
  }

  it("verifies a valid token and extracts claims", async () => {
    const { token, publicKey } = await makeToken();
    const verifier = new TokenVerifier({ issuer, resource, key: publicKey });
    const claims = await verifier.verify(token);
    expect(claims.subject).toBe("user_1");
    expect(claims.organizationId).toBe("org_123");
    expect(claims.accountId).toBe("acct_abc");
    expect(claims.scopes).toEqual(["wordpress.read", "wordpress.write"]);
  });

  it("rejects a token with the wrong audience", async () => {
    const { token, publicKey } = await makeToken();
    const verifier = new TokenVerifier({ issuer, resource: "https://other/mcp", key: publicKey });
    await expect(verifier.verify(token)).rejects.toThrow(/validation failed/);
  });

  it("enforces required scopes", async () => {
    const { token, publicKey } = await makeToken();
    const verifier = new TokenVerifier({ issuer, resource, key: publicKey });
    const claims = await verifier.verify(token);
    expect(() => requireScopes(claims, ["wordpress.read"])).not.toThrow();
    expect(() => requireScopes(claims, ["google.ads.write"])).toThrow();
  });

  it("rejects a token from a different issuer", async () => {
    const { token, publicKey } = await makeToken();
    const verifier = new TokenVerifier({
      issuer: "https://other.example/",
      resource,
      key: publicKey,
    });
    await expect(verifier.verify(token)).rejects.toThrow(/validation failed/);
  });

  it("rejects an expired token", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const token = await new SignJWT({ organization_id: "org_123" })
      .setProtectedHeader({ alg: "RS256" })
      .setSubject("user_1")
      .setIssuer(issuer)
      .setAudience(resource)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 120)
      .sign(privateKey);
    const verifier = new TokenVerifier({ issuer, resource, key: publicKey });
    await expect(verifier.verify(token)).rejects.toThrow(/validation failed/);
  });

  it("rejects a token that is not yet valid", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const token = await new SignJWT({ organization_id: "org_123" })
      .setProtectedHeader({ alg: "RS256" })
      .setSubject("user_1")
      .setIssuer(issuer)
      .setAudience(resource)
      .setNotBefore(Math.floor(Date.now() / 1000) + 3600)
      .setExpirationTime("1h")
      .sign(privateKey);
    const verifier = new TokenVerifier({ issuer, resource, key: publicKey });
    await expect(verifier.verify(token)).rejects.toThrow(/validation failed/);
  });

  it("rejects a signature from a different key", async () => {
    const { token } = await makeToken();
    const { publicKey } = await generateKeyPair("RS256");
    const verifier = new TokenVerifier({ issuer, resource, key: publicKey });
    await expect(verifier.verify(token)).rejects.toThrow(/validation failed/);
  });

  it("rejects a malformed compact token", async () => {
    const { publicKey } = await generateKeyPair("RS256");
    const verifier = new TokenVerifier({ issuer, resource, key: publicKey });
    await expect(verifier.verify("not-a-jwt")).rejects.toThrow(/validation failed/);
    await expect(verifier.verify("a.b")).rejects.toThrow(/validation failed/);
  });

  it("keeps the organization claim that was signed", async () => {
    const { token, publicKey } = await makeToken({ organization_id: "org-a" });
    const verifier = new TokenVerifier({ issuer, resource, key: publicKey });
    const claims = await verifier.verify(token);
    expect(claims.organizationId).toBe("org-a");
    expect(claims.organizationId).not.toBe("org-b");
  });
});
