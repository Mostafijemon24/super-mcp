# MCP OAuth

Federation does not run its own authorization-code client. Tokens are vault references on the server record. The adapter sends the revealed secret through the SDK auth provider `token()` hook. Callers cannot pass an `Authorization` header.

Issuer metadata is read from the registered server origin. The issuer must equal the tenant-configured `trustedIssuer`. A different issuer is blocked. Scopes outside `grantedScopes` return `SCOPE_REQUIRED`. An expired vault credential returns `REAUTH_REQUIRED`.

The SDK's PKCE, state, and redirect checks apply when an interactive provider is used. Super MCP does not disable issuer validation and does not set `skipIssuerMetadataValidation`. This phase does not add a new OAuth dance or a second secret store.
