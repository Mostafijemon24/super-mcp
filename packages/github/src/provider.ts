import { ConnectionStatus, Errors } from "@super-mcp/core";
import type {
  AuthorizationRedirect,
  BuildAuthorizationInput,
  ConnectionAccount,
  ConnectionProvider,
  ExchangeCodeInput,
  HealthResult,
  TokenSet,
} from "@super-mcp/connections";
import type { ProviderDefinition } from "@super-mcp/registry";
import type { GitHubApiClient } from "./client.js";
import { createAppJwt } from "./jwt.js";
import { mapInstallationPermissions } from "./permission-mapper.js";
import { GH_SCOPES, GITHUB_PROVIDER_ID, KNOWN_GITHUB_SCOPES } from "./scopes.js";

/** §6 — provider metadata registered in the ProviderRegistry. */
export const githubProvider: ProviderDefinition = {
  id: GITHUB_PROVIDER_ID,
  name: "GitHub",
  version: "1.0.0",
  category: "GITHUB",
  capabilities: [
    "github.repository.read",
    "github.contents.read",
    "github.contents.write",
    "github.issues.read",
    "github.issues.write",
    "github.pull_requests.read",
    "github.pull_requests.write",
    "github.checks.read",
    "github.actions.read",
    "github.deployments.read",
  ],
  requiredCredentials: ["github-app-installation-token"],
  documentation: "docs/GITHUB.md",
};

/** TokenSet carrying the installation id needed to re-mint the 1-hour token. */
export interface GitHubTokenSet extends TokenSet {
  readonly installationId: number;
}

/** Enriched connection account persisted in `connection.account`. */
export interface GitHubConnectionAccount extends ConnectionAccount {
  readonly login: string;
  readonly accountType: string;
  readonly installationId: number;
  readonly repositorySelection?: string;
}

export interface GitHubAppProviderDeps {
  readonly appId: string;
  readonly privateKeyPem: string;
  /** The App's public slug, used to build the installation URL. */
  readonly appSlug: string;
  readonly client: GitHubApiClient;
  readonly now?: () => number;
}

/**
 * GitHub App installation connection provider (§4).
 *
 * GitHub App installation is deliberately NOT OAuth authorization-code: the user
 * installs the App (not a token paste, §5), GitHub redirects back with an
 * `installation_id`, and the server mints SHORT-LIVED (1-hour) installation access
 * tokens signed by the App's private key (RS256 JWT). We therefore implement the
 * `ConnectionProvider` interface directly — reusing the ConnectionManager,
 * CredentialVault, and PendingAuthorizationStore — rather than the OAuth base whose
 * refresh-token semantics do not apply. The installation id (not a secret) rides in
 * the stored TokenSet so the 1-hour token can be re-minted on demand.
 *
 * The App id + private key are PROVIDER configuration, never tenant credentials,
 * and are never logged or returned to the AI host (§4, §47).
 */
export class GitHubAppProvider implements ConnectionProvider {
  readonly id = GITHUB_PROVIDER_ID;
  readonly displayName = "GitHub";
  readonly defaultScopes: readonly string[] = KNOWN_GITHUB_SCOPES;

  private readonly appId: string;
  private readonly privateKeyPem: string;
  private readonly appSlug: string;
  private readonly client: GitHubApiClient;
  private readonly now: () => number;

  constructor(deps: GitHubAppProviderDeps) {
    this.appId = deps.appId;
    this.privateKeyPem = deps.privateKeyPem;
    this.appSlug = deps.appSlug;
    this.client = deps.client;
    this.now = deps.now ?? (() => Date.now());
  }

  private appJwt(): string {
    return createAppJwt({ appId: this.appId, privateKeyPem: this.privateKeyPem, now: this.now });
  }

  /**
   * The "authorization URL" for a GitHub App is its installation page. The single-
   * use `state` is round-tripped so the callback can be correlated; no PKCE is used
   * by GitHub's installation flow (the base generates one, which we simply omit).
   */
  buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect {
    const url = new URL(`https://github.com/apps/${encodeURIComponent(this.appSlug)}/installations/new`);
    url.searchParams.set("state", input.state);
    return { authorizationUrl: url.toString(), state: input.state };
  }

  /**
   * "Exchange" the installation id (passed back as `code`) for a 1-hour
   * installation access token. The installation id is embedded in the returned
   * TokenSet so `refresh` can re-mint without another identity round-trip.
   */
  async exchangeCode(input: ExchangeCodeInput): Promise<TokenSet> {
    const installationId = Number(input.code);
    if (!Number.isInteger(installationId) || installationId <= 0) {
      throw Errors.validation("GitHub callback did not include a valid installation_id");
    }
    return this.mintTokenSet(installationId);
  }

  /** Re-mint the 1-hour installation token (there is no refresh token). */
  async refresh(tokenSet: TokenSet): Promise<TokenSet> {
    const installationId = (tokenSet as GitHubTokenSet).installationId;
    if (!Number.isInteger(installationId) || installationId <= 0) {
      throw Errors.reauthRequired("GitHub connection is missing its installation id; reconnect");
    }
    return this.mintTokenSet(installationId);
  }

  /**
   * Best-effort revoke. The installation token expires within the hour regardless;
   * the ConnectionManager also destroys the stored credential so it cannot be
   * reused. Uninstalling the App is a user action on GitHub.
   */
  async revoke(_tokenSet: TokenSet): Promise<void> {
    return;
  }

  /** §12 — resolve the installation's account (JWT-authenticated). */
  async discoverAccount(tokenSet: TokenSet): Promise<ConnectionAccount> {
    const installationId = (tokenSet as GitHubTokenSet).installationId;
    const res = await this.client.getInstallation(this.appJwt(), installationId);
    const d = res.data as {
      account?: { login?: string; type?: string };
      repository_selection?: string;
      permissions?: Record<string, string>;
    };
    const login = d.account?.login ?? "unknown";
    const account: GitHubConnectionAccount = {
      accountId: login,
      displayName: login,
      login,
      accountType: d.account?.type ?? "Organization",
      installationId,
      ...(d.repository_selection ? { repositorySelection: d.repository_selection } : {}),
    };
    return account;
  }

  /** §44 — a REAL authorized API call proves the installation token works. */
  async healthCheck(tokenSet: TokenSet): Promise<HealthResult> {
    try {
      const token = await this.freshToken(tokenSet);
      await this.client.listInstallationRepositories(token);
      return { status: ConnectionStatus.CONNECTED, checkedAt: new Date().toISOString() };
    } catch (e) {
      return {
        status: ConnectionStatus.ERROR,
        checkedAt: new Date().toISOString(),
        detail: e instanceof Error ? e.message : "health check failed",
      };
    }
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private async freshToken(tokenSet: TokenSet): Promise<string> {
    const now = Math.floor(this.now() / 1000);
    if (tokenSet.expiresAt > 0 && tokenSet.expiresAt - 60 <= now) {
      return (await this.refresh(tokenSet)).accessToken;
    }
    return tokenSet.accessToken;
  }

  private async mintTokenSet(installationId: number): Promise<GitHubTokenSet> {
    const minted = await this.client.createInstallationToken(this.appJwt(), installationId);
    const expiresAt = Math.floor(new Date(minted.expiresAt).getTime() / 1000);
    const scopes = mapInstallationPermissions(minted.permissions);
    // Always include at least metadata.read so pure-metadata reads are usable.
    if (scopes.length === 0) scopes.push(GH_SCOPES.METADATA_READ);
    return {
      accessToken: minted.token,
      tokenType: "token",
      expiresAt,
      scopes,
      installationId,
    };
  }
}
