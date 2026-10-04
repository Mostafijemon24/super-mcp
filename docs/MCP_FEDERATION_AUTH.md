# Federation authentication

External credentials are stored with `CredentialVault.store_` under the reference `mcp-federation:<federationServerId>`. The federation tables store the vault id, not the token.

Reveal uses the organization id as additional authenticated data. A token for organization A is not returned to organization B. A token stored for server A is attached only when that server's session is opened.

OAuth metadata is read from the same origin's `/.well-known/oauth-authorization-server`. Super MCP keeps the issuer and supported scopes. It does not navigate to an `authorization_endpoint` or `token_endpoint` supplied by the external server. If the server was registered with `trustedIssuer`, a different issuer is blocked before any MCP connection.

Scopes beyond the tenant-approved `grantedScopes` return `SCOPE_REQUIRED`. An expired credential returns `REAUTH_REQUIRED` and no unauthenticated mutation is sent. A server marked `authRequired` without a credential returns `EXTERNAL_CREDENTIAL_REQUIRED` and status `AUTH_REQUIRED`.

This phase does not add a second OAuth stack. Full authorization-code login continues to belong to `ConnectionManager`. Federation does not silently refresh or widen scopes.

Removing a server drops the local credential reference. Super MCP does not claim that the remote authorization server revoked the token.
