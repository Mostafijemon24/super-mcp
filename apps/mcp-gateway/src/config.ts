import { env } from "@super-mcp/core";

/**
 * Gateway configuration, resolved from the environment.
 *
 * The MCP server is a RESOURCE SERVER: it validates tokens issued by an external
 * authorization server. Auth enforcement is enabled only when an issuer + JWKS
 * are configured; otherwise the server still responds to unauthenticated /mcp
 * requests with a 401 + discovery challenge (secure by default, §20).
 */
export interface GatewayConfig {
  readonly port: number;
  readonly publicBaseUrl: string;
  readonly resource: string;
  readonly auth:
    | {
        readonly enabled: true;
        readonly issuer: string;
        readonly jwksUri: string;
        readonly authorizationEndpoint: string;
        readonly tokenEndpoint: string;
        readonly revocationEndpoint?: string;
      }
    | { readonly enabled: false };
  readonly supportedScopes: readonly string[];
}

const DEFAULT_SCOPES = [
  "wordpress.read",
  "wordpress.write",
  "seo.read",
  "ads.read",
  "ads.write",
  "media.generate",
];

export function loadGatewayConfig(): GatewayConfig {
  const port = env.number("MCP_GATEWAY_PORT", 8787);
  const publicBaseUrl = env.string("PUBLIC_BASE_URL", `http://localhost:${port}`);
  const resource = env.string("AUTH_RESOURCE", `${publicBaseUrl}/mcp`);

  const issuer = env.optional("AUTH_ISSUER");
  const jwksUri = env.optional("AUTH_JWKS_URI");
  const authorizationEndpoint = env.optional("AUTH_AUTHORIZATION_ENDPOINT");
  const tokenEndpoint = env.optional("AUTH_TOKEN_ENDPOINT");

  const authEnabled = Boolean(issuer && jwksUri && authorizationEndpoint && tokenEndpoint);

  return {
    port,
    publicBaseUrl,
    resource,
    supportedScopes: DEFAULT_SCOPES,
    auth: authEnabled
      ? {
          enabled: true,
          issuer: issuer as string,
          jwksUri: jwksUri as string,
          authorizationEndpoint: authorizationEndpoint as string,
          tokenEndpoint: tokenEndpoint as string,
          ...(env.optional("AUTH_REVOCATION_ENDPOINT")
            ? { revocationEndpoint: env.string("AUTH_REVOCATION_ENDPOINT") }
            : {}),
        }
      : { enabled: false },
  };
}

export function resourceMetadataUrl(config: GatewayConfig): string {
  return `${config.publicBaseUrl}/.well-known/oauth-protected-resource`;
}
