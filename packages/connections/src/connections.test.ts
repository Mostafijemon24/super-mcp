import { describe, expect, it, beforeEach } from "vitest";
import { ConnectionStatus } from "@super-mcp/core";
import {
  CredentialVault,
  EnvelopeCipher,
  InMemoryVaultStore,
} from "@super-mcp/security";
import {
  ConnectionManager,
  InMemoryConnectionStore,
  InMemoryPendingAuthorizationStore,
  OAuthConnectionProvider,
  type ConnectionAccount,
  type HealthResult,
  type OAuthProviderConfig,
  type TokenSet,
} from "./index.js";

/** A concrete test provider backed by an in-memory fake authorization server. */
class FakeProvider extends OAuthConnectionProvider {
  constructor(config: Omit<OAuthProviderConfig, "fetchImpl">) {
    super({
      ...config,
      fetchImpl: async (_url, init) => {
        const body = new URLSearchParams(
          (init?.body as URLSearchParams | undefined)?.toString() ?? "",
        );
        const grant = body.get("grant_type");
        const token: Record<string, unknown> = {
          token_type: "Bearer",
          expires_in: 3600,
          scope: "wordpress.read wordpress.write",
          access_token: grant === "refresh_token" ? "at_refreshed" : "at_initial",
          refresh_token: "rt_initial",
        };
        return new Response(JSON.stringify(token), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
  }

  async discoverAccount(_tokenSet: TokenSet): Promise<ConnectionAccount> {
    return { accountId: "acct_1", email: "owner@example.com", organization: "Example Agency" };
  }

  async healthCheck(tokenSet: TokenSet): Promise<HealthResult> {
    // A real provider performs an authorized API call here; the fake asserts the
    // token is present as a stand-in.
    return {
      status: tokenSet.accessToken ? ConnectionStatus.CONNECTED : ConnectionStatus.ERROR,
      checkedAt: new Date().toISOString(),
    };
  }
}

function makeManager() {
  const cipher = new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() });
  const vault = new CredentialVault(cipher, new InMemoryVaultStore());
  const manager = new ConnectionManager({
    connections: new InMemoryConnectionStore(),
    pending: new InMemoryPendingAuthorizationStore(),
    vault,
    defaultRedirectUri: "https://mcp.example.com/connect/callback",
  });
  manager.registerProvider(
    new FakeProvider({
      id: "wordpress",
      displayName: "WordPress",
      clientId: "client_abc",
      authorizationEndpoint: "https://auth.example.com/authorize",
      tokenEndpoint: "https://auth.example.com/token",
      revocationEndpoint: "https://auth.example.com/revoke",
      defaultScopes: ["wordpress.read"],
    }),
  );
  return manager;
}

describe("ConnectionManager one-click flow", () => {
  let manager: ConnectionManager;
  beforeEach(() => {
    manager = makeManager();
  });

  async function connect(userId = "user_1") {
    const begin = await manager.beginConnection({
      providerId: "wordpress",
      organizationId: "org_1",
      userId,
    });
    return manager.completeConnection({ state: begin.state, code: "auth_code_xyz" });
  }

  it("builds an OAuth 2.1 + PKCE authorization URL", async () => {
    const begin = await manager.beginConnection({
      providerId: "wordpress",
      organizationId: "org_1",
      userId: "user_1",
    });
    const url = new URL(begin.authorizationUrl);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    expect(url.searchParams.get("state")).toBe(begin.state);
  });

  it("completes the connection and stores encrypted tokens", async () => {
    const connection = await connect();
    expect(connection.status).toBe(ConnectionStatus.CONNECTED);
    expect(connection.account?.email).toBe("owner@example.com");
    expect(connection.credentialId).toBeTruthy();
    // access token is retrievable (decrypted) and valid
    expect(await manager.getAccessToken(connection.id, "org_1")).toBe("at_initial");
  });

  it("rejects reused authorization state (replay protection)", async () => {
    const begin = await manager.beginConnection({
      providerId: "wordpress",
      organizationId: "org_1",
      userId: "user_1",
    });
    await manager.completeConnection({ state: begin.state, code: "code1" });
    await expect(
      manager.completeConnection({ state: begin.state, code: "code2" }),
    ).rejects.toThrow(/already-used/);
  });

  it("performs a real health self-test", async () => {
    const connection = await connect();
    const tested = await manager.testConnection(connection.id, "org_1");
    expect(tested.status).toBe(ConnectionStatus.CONNECTED);
    expect(tested.lastVerifiedAt).toBeTruthy();
  });

  it("supports multiple accounts for the same provider", async () => {
    await connect("user_1");
    await connect("user_2");
    const accounts = await manager.listAccounts("org_1", "wordpress");
    expect(accounts).toHaveLength(2);
  });

  it("refreshes and rotates the stored credential", async () => {
    const connection = await connect();
    const refreshed = await manager.refreshConnection(connection.id, "org_1");
    expect(refreshed.status).toBe(ConnectionStatus.CONNECTED);
    expect(await manager.getAccessToken(connection.id, "org_1")).toBe("at_refreshed");
  });

  it("disconnects: revokes and removes connection + credential", async () => {
    const connection = await connect();
    await manager.disconnect(connection.id, "org_1");
    expect(await manager.getConnection(connection.id, "org_1")).toBeUndefined();
  });

  it("enforces tenant isolation on connection access", async () => {
    const connection = await connect();
    expect(await manager.getConnection(connection.id, "org_2")).toBeUndefined();
  });
});
