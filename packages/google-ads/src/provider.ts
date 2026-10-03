import { ConnectionStatus } from "@super-mcp/core";
import {
  OAuthConnectionProvider,
  type AuthorizationRedirect,
  type BuildAuthorizationInput,
  type ConnectionAccount,
  type HealthResult,
  type OAuthProviderConfig,
  type TokenSet,
} from "@super-mcp/connections";
import type { ProviderDefinition } from "@super-mcp/registry";
import { GOOGLE_ADS_OAUTH_SCOPE, GOOGLE_OAUTH } from "./api-version.js";
import type { GoogleAdsClient } from "./client.js";
import { GOOGLE_ADS_PROVIDER_ID } from "./scopes.js";
import { parseAccessibleCustomers } from "./customer-resolver.js";

/** §38 — provider metadata registered in the ProviderRegistry. */
export const googleAdsProvider: ProviderDefinition = {
  id: GOOGLE_ADS_PROVIDER_ID,
  name: "Google Ads",
  version: "1.0.0",
  category: "ADS",
  capabilities: [
    "ads.account.read",
    "ads.campaign.read",
    "ads.campaign.write",
    "ads.budget.read",
    "ads.budget.write",
    "ads.reporting.read",
  ],
  requiredCredentials: ["google-oauth-refresh-token"],
  documentation: "docs/GOOGLE_ADS.md",
};

export interface GoogleAdsOAuthProviderDeps {
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly client: GoogleAdsClient;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Google Ads OAuth 2.1 provider (shape B — §4). Reuses the generic
 * authorization-code-with-PKCE base; only Google-specific account discovery and a
 * REAL authorized health check live here (§32–33). The durable credential is the
 * OAuth token set stored in the CredentialVault — there is no connector.
 */
export class GoogleAdsOAuthProvider extends OAuthConnectionProvider {
  private readonly client: GoogleAdsClient;

  constructor(deps: GoogleAdsOAuthProviderDeps) {
    const config: OAuthProviderConfig = {
      id: GOOGLE_ADS_PROVIDER_ID,
      displayName: "Google Ads",
      clientId: deps.clientId,
      ...(deps.clientSecret ? { clientSecret: deps.clientSecret } : {}),
      authorizationEndpoint: GOOGLE_OAUTH.AUTHORIZATION_ENDPOINT,
      tokenEndpoint: GOOGLE_OAUTH.TOKEN_ENDPOINT,
      revocationEndpoint: GOOGLE_OAUTH.REVOCATION_ENDPOINT,
      defaultScopes: [GOOGLE_ADS_OAUTH_SCOPE],
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    };
    super(config);
    this.client = deps.client;
  }

  /**
   * Google requires `access_type=offline` + `prompt=consent` to reliably issue a
   * refresh token (§32). `include_granted_scopes` enables incremental auth.
   */
  override buildAuthorizationUrl(input: BuildAuthorizationInput): AuthorizationRedirect {
    const base = super.buildAuthorizationUrl(input);
    const url = new URL(base.authorizationUrl);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    return { authorizationUrl: url.toString(), state: base.state };
  }

  /** Minimal profile (§30). Full hierarchy is discovered + persisted separately. */
  async discoverAccount(tokenSet: TokenSet): Promise<ConnectionAccount> {
    const result = await this.client.listAccessibleCustomers(tokenSet.accessToken);
    const customers = parseAccessibleCustomers(result.data);
    const first = customers[0];
    return {
      accountId: first ?? "unresolved",
      displayName: `${customers.length} accessible Google Ads customer(s)`,
    };
  }

  /**
   * §33 — a REAL authorized API call (list accessible customers). A stored
   * refresh token is NOT proof of a healthy connection.
   */
  async healthCheck(tokenSet: TokenSet): Promise<HealthResult> {
    try {
      const result = await this.client.listAccessibleCustomers(tokenSet.accessToken);
      const customers = parseAccessibleCustomers(result.data);
      return {
        status: customers.length > 0 ? ConnectionStatus.CONNECTED : ConnectionStatus.DEGRADED,
        checkedAt: new Date().toISOString(),
        ...(customers.length === 0 ? { detail: "No accessible Google Ads customers" } : {}),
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
