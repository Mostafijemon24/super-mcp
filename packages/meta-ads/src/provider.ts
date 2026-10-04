import { ConnectionStatus, Errors } from "@super-mcp/core";
import {
  OAuthConnectionProvider,
  type AuthorizationRedirect,
  type BuildAuthorizationInput,
  type ConnectionAccount,
  type ExchangeCodeInput,
  type HealthResult,
  type OAuthProviderConfig,
  type TokenSet,
} from "@super-mcp/connections";
import type { ProviderDefinition } from "@super-mcp/registry";
import {
  META_FULL_OAUTH_SCOPES,
  metaOAuthEndpoints,
  resolveApiVersion,
} from "./api-version.js";
import type { MetaMarketingClient } from "./client.js";
import { META_ADS_PROVIDER_ID } from "./scopes.js";

/** §5 — provider metadata registered in the ProviderRegistry. */
export const metaAdsProvider: ProviderDefinition = {
  id: META_ADS_PROVIDER_ID,
  name: "Meta Ads",
  version: "1.0.0",
  category: "ADS",
  capabilities: [
    "ads.business.read",
    "ads.account.read",
    "ads.campaign.read",
    "ads.campaign.write",
    "ads.adset.read",
    "ads.adset.write",
    "ads.budget.write",
    "ads.insights.read",
  ],
  requiredCredentials: ["meta-oauth-access-token"],
  documentation: "docs/META_ADS.md",
};

export interface MetaOAuthProviderDeps {
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly client: MetaMarketingClient;
  readonly apiVersion?: string;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Meta Ads OAuth 2.0 provider (shape B — §4). Reuses the generic
 * authorization-code-with-PKCE base, but models META'S token lifecycle correctly
 * (§32): Meta does NOT issue refresh tokens. The authorization code is exchanged
 * for a short-lived user token, which is then exchanged for a LONG-LIVED token
 * (~60 days). "Refresh" re-extends the long-lived token while it is still valid;
 * once expired, re-authorization is required. No Google-style refresh-token
 * semantics are invented.
 */
export class MetaOAuthProvider extends OAuthConnectionProvider {
  private readonly client: MetaMarketingClient;
  private readonly appId: string;
  private readonly appSecret?: string;

  constructor(deps: MetaOAuthProviderDeps) {
    const version = resolveApiVersion(deps.apiVersion);
    const endpoints = metaOAuthEndpoints(version);
    const config: OAuthProviderConfig = {
      id: META_ADS_PROVIDER_ID,
      displayName: "Meta Ads",
      clientId: deps.clientId,
      ...(deps.clientSecret ? { clientSecret: deps.clientSecret } : {}),
      authorizationEndpoint: endpoints.authorizationEndpoint,
      tokenEndpoint: endpoints.tokenEndpoint,
      defaultScopes: META_FULL_OAUTH_SCOPES,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    };
    super(config);
    this.client = deps.client;
    this.appId = deps.clientId;
    if (deps.clientSecret) this.appSecret = deps.clientSecret;
  }

  /** Facebook's authorization dialog expects comma-separated scopes. */
  override buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect {
    const base = super.buildAuthorizationUrl(input);
    const url = new URL(base.authorizationUrl);
    url.searchParams.set("scope", input.scopes.join(","));
    return { authorizationUrl: url.toString(), state: base.state };
  }

  /**
   * Exchange the auth code for a short-lived token, then immediately upgrade it to
   * a long-lived token (§32). The long-lived token has no refresh token.
   */
  override async exchangeCode(input: ExchangeCodeInput): Promise<TokenSet> {
    const short = await super.exchangeCode(input);
    if (!this.appSecret) return short;
    const long = await this.client.exchangeForLongLivedToken(
      short.accessToken,
      this.appId,
      this.appSecret,
    );
    const expiresAt =
      long.expiresIn > 0 ? Math.floor(Date.now() / 1000) + long.expiresIn : short.expiresAt;
    return { accessToken: long.accessToken, tokenType: short.tokenType, expiresAt, scopes: short.scopes };
  }

  /**
   * Meta has no refresh token. Re-extend the long-lived token while it is still
   * valid; once expired, require re-authorization (§32).
   */
  override async refresh(tokenSet: TokenSet): Promise<TokenSet> {
    if (!this.appSecret) {
      throw Errors.reauthRequired("Meta connection cannot be refreshed without an app secret; reconnect");
    }
    const now = Math.floor(Date.now() / 1000);
    if (tokenSet.expiresAt > 0 && tokenSet.expiresAt <= now) {
      throw Errors.reauthRequired("Meta access token expired; re-authorization required");
    }
    const long = await this.client.exchangeForLongLivedToken(
      tokenSet.accessToken,
      this.appId,
      this.appSecret,
    );
    const expiresAt = long.expiresIn > 0 ? now + long.expiresIn : tokenSet.expiresAt;
    return { accessToken: long.accessToken, tokenType: tokenSet.tokenType, expiresAt, scopes: tokenSet.scopes };
  }

  /** Meta tokens are revoked by deleting app permissions; best-effort no-op here. */
  override async revoke(_tokenSet: TokenSet): Promise<void> {
    // Meta revocation is DELETE /{user-id}/permissions; the ConnectionManager
    // still destroys the stored credential so the connection cannot be reused.
    return;
  }

  /** Minimal profile (§30). Full business/account discovery happens separately. */
  async discoverAccount(tokenSet: TokenSet): Promise<ConnectionAccount> {
    const me = await this.client.getMe(tokenSet.accessToken);
    const d = me.data as { id?: string; name?: string };
    return {
      accountId: d.id ?? "unresolved",
      ...(d.name ? { displayName: d.name } : {}),
    };
  }

  /** §45 — a REAL authorized API call (GET /me). A stored token is NOT proof. */
  async healthCheck(tokenSet: TokenSet): Promise<HealthResult> {
    try {
      const me = await this.client.getMe(tokenSet.accessToken);
      const ok = Boolean((me.data as { id?: string }).id);
      return {
        status: ok ? ConnectionStatus.CONNECTED : ConnectionStatus.DEGRADED,
        checkedAt: new Date().toISOString(),
        ...(ok ? {} : { detail: "Meta identity probe returned no id" }),
      };
    } catch (e) {
      return {
        status: ConnectionStatus.ERROR,
        checkedAt: new Date().toISOString(),
        detail: e instanceof Error ? e.message : "health check failed",
      };
    }
  }
}
