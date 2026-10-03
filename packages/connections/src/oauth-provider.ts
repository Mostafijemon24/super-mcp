import { Errors } from "@super-mcp/core";
import type {
  AuthorizationRedirect,
  BuildAuthorizationInput,
  ConnectionAccount,
  ConnectionProvider,
  ExchangeCodeInput,
  HealthResult,
  TokenSet,
} from "./types.js";

type FetchLike = typeof fetch;

export interface OAuthProviderConfig {
  readonly id: string;
  readonly displayName: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string;
  readonly defaultScopes: readonly string[];
  /** Injectable for tests. Defaults to global fetch. */
  readonly fetchImpl?: FetchLike;
}

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}

/**
 * Standards-first OAuth 2.1 + PKCE provider base (§14, §19, §226).
 *
 * Implements the generic authorization-code-with-PKCE flow so concrete
 * providers only need to supply account discovery and a real health check.
 * This keeps all provider-specific business logic out of the orchestration core.
 */
export abstract class OAuthConnectionProvider implements ConnectionProvider {
  readonly id: string;
  readonly displayName: string;
  readonly defaultScopes: readonly string[];
  protected readonly config: OAuthProviderConfig;
  protected readonly fetchImpl: FetchLike;

  constructor(config: OAuthProviderConfig) {
    this.id = config.id;
    this.displayName = config.displayName;
    this.defaultScopes = config.defaultScopes;
    this.config = config;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect {
    const url = new URL(this.config.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("scope", input.scopes.join(" "));
    url.searchParams.set("state", input.state);
    url.searchParams.set("code_challenge", input.codeChallenge);
    url.searchParams.set("code_challenge_method", input.codeChallengeMethod);
    if (input.loginHint) url.searchParams.set("login_hint", input.loginHint);
    return { authorizationUrl: url.toString(), state: input.state };
  }

  async exchangeCode(input: ExchangeCodeInput): Promise<TokenSet> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: this.config.clientId,
      code_verifier: input.codeVerifier,
    });
    if (this.config.clientSecret) body.set("client_secret", this.config.clientSecret);
    return this.tokenRequest(body);
  }

  async refresh(tokenSet: TokenSet): Promise<TokenSet> {
    if (!tokenSet.refreshToken) {
      throw Errors.reauthRequired("No refresh token available; re-authorization required");
    }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tokenSet.refreshToken,
      client_id: this.config.clientId,
    });
    if (this.config.clientSecret) body.set("client_secret", this.config.clientSecret);
    const refreshed = await this.tokenRequest(body);
    // Refresh-token rotation: keep the old refresh token if the server did not
    // return a new one (§36).
    return refreshed.refreshToken
      ? refreshed
      : { ...refreshed, refreshToken: tokenSet.refreshToken };
  }

  async revoke(tokenSet: TokenSet): Promise<void> {
    if (!this.config.revocationEndpoint) return; // best-effort (§37)
    const body = new URLSearchParams({
      token: tokenSet.refreshToken ?? tokenSet.accessToken,
      client_id: this.config.clientId,
    });
    if (this.config.clientSecret) body.set("client_secret", this.config.clientSecret);
    await this.fetchImpl(this.config.revocationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  }

  protected async tokenRequest(body: URLSearchParams): Promise<TokenSet> {
    const res = await this.fetchImpl(this.config.tokenEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw Errors.providerUnavailable(
        `Token endpoint returned ${res.status} for provider ${this.id}`,
        { details: { status: res.status, body: text.slice(0, 500) } },
      );
    }
    const json = (await res.json()) as RawTokenResponse;
    if (!json.access_token) {
      throw Errors.providerUnavailable(`Token response missing access_token for ${this.id}`);
    }
    const expiresAt =
      typeof json.expires_in === "number"
        ? Math.floor(Date.now() / 1000) + json.expires_in
        : 0;
    return {
      accessToken: json.access_token,
      ...(json.refresh_token ? { refreshToken: json.refresh_token } : {}),
      tokenType: json.token_type ?? "Bearer",
      expiresAt,
      scopes: json.scope ? json.scope.split(/\s+/).filter(Boolean) : [],
    };
  }

  abstract discoverAccount(tokenSet: TokenSet): Promise<ConnectionAccount>;
  abstract healthCheck(tokenSet: TokenSet): Promise<HealthResult>;
}
