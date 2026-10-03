# Authentication & Authorization

Super MCP keeps **authentication** (who is the user?) and **authorization** (what
may they do?) strictly separate (spec §13). The MCP server is a **Resource
Server**: it validates access tokens but **never issues them** (§18, §71). Tokens
are minted by a dedicated external Authorization Server / IdP (Auth0, Keycloak,
Cognito, Clerk, or any OIDC provider — §17).

## Why separate the AS from the MCP server?

Keeping the authorization server independent of the resource server is the more
maintainable, standards-aligned model recommended by the MCP authorization
architecture. Super MCP therefore validates, resolves tenant/account context, and
enforces scopes — but delegates login, consent, and token issuance to the IdP.

## OAuth 2.1 + PKCE (§14)

- **Authorization Code flow + PKCE (S256 only).** The insecure implicit flow is
  never advertised or used — `grant_types_supported` excludes `implicit` and
  `code_challenge_methods_supported` is exactly `["S256"]`.
- `@super-mcp/auth` provides `createPkcePair()`, `codeChallengeS256()`,
  `verifyPkce()`, plus `generateState()` / `generateNonce()` for CSRF/replay
  protection.

## Discovery (§15, §16, §20)

| Endpoint | RFC | Purpose |
| --- | --- | --- |
| `GET /.well-known/oauth-protected-resource` | RFC 9728 | lists the resource id + its authorization server(s) + supported scopes |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 | mirrors the configured AS endpoints/grants/PKCE methods |

When a client calls `/mcp` without a valid token it receives **401** with:

```
WWW-Authenticate: Bearer resource_metadata="https://<host>/.well-known/oauth-protected-resource", error="invalid_token", error_description="..."
```

A compatible host reads `resource_metadata`, discovers the authorization server,
and begins the OAuth flow automatically — this is the mechanism behind
**one-click / zero-hassle reconnection** (§28, §226). No token is ever copied by
hand.

## Token verification (§18)

`TokenVerifier.verify(token)` checks, via the AS's JWKS:

1. signature, 2. issuer, 3. audience/resource (RFC 8707), 4. expiry (with small
clock tolerance), then extracts `subject`, `organizationId`, `accountId`,
`clientId`, and `scopes` (`scope` string or `scp` array).

`requireScopes(claims, [...])` throws `SCOPE_REQUIRED` listing the missing scopes,
which the transport turns into a scope-escalation challenge (§41).

## Scopes & least privilege (§40–43)

Scopes follow `domain.resource.action`, e.g. `wordpress.read`,
`wordpress.pages.delete`, `google.ads.write`, `google.analytics.read`. The
platform requests **only** the scopes needed for the current capability
(progressive consent, §42) and supports per-tool authorization (§43).

## Configuration

Set in `.env` (see `.env.example`):

```
AUTH_ISSUER, AUTH_AUTHORIZATION_ENDPOINT, AUTH_TOKEN_ENDPOINT,
AUTH_REVOCATION_ENDPOINT, AUTH_JWKS_URI, AUTH_RESOURCE
```

If these are **not** configured, the gateway is secure by default: `/mcp` rejects
every request with a discovery challenge rather than silently allowing
unauthenticated access (RULE 3).

## Not yet implemented

Device Authorization flow (§26), CLI `supermcp login` (§27), QR connect (§25),
and the hosted consent UI (§158) are scheduled in later phases. The standards
primitives they build on (PKCE, state, discovery) already exist here.
