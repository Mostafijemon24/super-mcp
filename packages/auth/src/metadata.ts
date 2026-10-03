/**
 * OAuth / MCP authorization discovery metadata (§15, §16, §20).
 *
 * - Protected Resource Metadata: RFC 9728 (`/.well-known/oauth-protected-resource`).
 *   Lets an MCP client that received a 401 discover which authorization server(s)
 *   guard this resource.
 * - Authorization Server Metadata: RFC 8414 (`/.well-known/oauth-authorization-server`).
 *   Describes endpoints, grant types and PKCE methods.
 */

/** RFC 9728 — OAuth 2.0 Protected Resource Metadata. */
export interface ProtectedResourceMetadata {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly scopes_supported?: readonly string[];
  readonly bearer_methods_supported?: readonly string[];
  readonly resource_documentation?: string;
}

/** RFC 8414 — OAuth 2.0 Authorization Server Metadata. */
export interface AuthorizationServerMetadata {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly jwks_uri: string;
  readonly revocation_endpoint?: string;
  readonly registration_endpoint?: string;
  readonly scopes_supported?: readonly string[];
  readonly response_types_supported: readonly string[];
  readonly grant_types_supported: readonly string[];
  readonly code_challenge_methods_supported: readonly string[];
  readonly token_endpoint_auth_methods_supported?: readonly string[];
}

export interface BuildProtectedResourceInput {
  readonly resource: string;
  readonly authorizationServers: readonly string[];
  readonly scopesSupported?: readonly string[];
  readonly documentationUrl?: string;
}

export function buildProtectedResourceMetadata(
  input: BuildProtectedResourceInput,
): ProtectedResourceMetadata {
  return {
    resource: input.resource,
    authorization_servers: input.authorizationServers,
    ...(input.scopesSupported ? { scopes_supported: input.scopesSupported } : {}),
    bearer_methods_supported: ["header"],
    ...(input.documentationUrl ? { resource_documentation: input.documentationUrl } : {}),
  };
}

export interface BuildAuthServerInput {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly revocationEndpoint?: string;
  readonly scopesSupported?: readonly string[];
}

export function buildAuthorizationServerMetadata(
  input: BuildAuthServerInput,
): AuthorizationServerMetadata {
  return {
    issuer: input.issuer,
    authorization_endpoint: input.authorizationEndpoint,
    token_endpoint: input.tokenEndpoint,
    jwks_uri: input.jwksUri,
    ...(input.revocationEndpoint ? { revocation_endpoint: input.revocationEndpoint } : {}),
    ...(input.scopesSupported ? { scopes_supported: input.scopesSupported } : {}),
    // OAuth 2.1: authorization-code + refresh only; no implicit grant.
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_basic"],
  };
}
