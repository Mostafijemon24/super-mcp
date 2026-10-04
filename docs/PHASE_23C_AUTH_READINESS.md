# Phase 23C-A — Auth readiness

Auth0 is the selected authorization server. The gateway remains a resource server: it validates access tokens and does not mint them, and it does not perform the login redirect.

No Auth0 tenant hostname, client secret, access token, or encryption key is stored in this repository.

## What the five variables cover

`AUTH_ISSUER`, `AUTH_JWKS_URI`, `AUTH_AUTHORIZATION_ENDPOINT`, `AUTH_TOKEN_ENDPOINT`, and `AUTH_RESOURCE` are sufficient for the existing verifier.

`TokenVerifier` checks:

- compact JWS signature, through the remote JWKS
- issuer, exact match
- audience, exact match to `AUTH_RESOURCE` (RFC 8707 resource identifier)
- expiration, with a five-second clock tolerance
- not-before, when the token contains `nbf`

`jose` rejects `alg: none` and an unknown signing key. This code does not add a separate `typ` allow-list. Auth0 access tokens remain subject to the checks above.

Authentication stays enabled. A gateway with `SUPER_MCP_ENVIRONMENT=staging` or `production` refuses to listen when any of the four endpoints is missing. `/mcp` returns 401 when authentication is not configured, including when a bearer token is presented. `authEnabled=false` is not a production mode.

`AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`, and a gateway callback URL are not part of this resource server.

## Auth0 resource and audience

MCP clients send the RFC 8707 `resource` parameter. Auth0 historically reads `audience` instead. With the compatibility profile off, Auth0 can ignore `resource` and issue a token whose `aud` is not the API identifier. This gateway will reject that token. That rejection stays in place.

Before deployment, in the Auth0 tenant:

1. Create an API whose Identifier is an absolute URI. That same URI is `AUTH_RESOURCE`. The identifier is chosen in Auth0 and copied into the server environment. It is not hardcoded here.
2. Settings → Advanced → enable **Resource Parameter Compatibility Profile**.
3. Settings → Advanced → enable **Include Issuer in Authorization Responses**.
4. Use RS256. If a request contains both `resource` and `audience`, Auth0 uses `audience`. Clients should send `resource` equal to the API Identifier.

Copy `issuer`, `authorization_endpoint`, `token_endpoint`, and `jwks_uri` from the tenant's `/.well-known/openid-configuration`. Comparison is exact, including the issuer's trailing slash. A difference throws `AUTH_CONFIGURATION_MISMATCH` and does not include the values in the error.

## Organization claim

Signature validation does not choose the tenant. The access token must contain `organization_id`, `org_id`, or `org` set to the Super MCP organization id. The database membership resolver then requires an active membership for that subject and organization. A token for another organization is rejected.

Auth0's built-in organization identifier is not the Super MCP organization id unless it was deliberately given that value. This phase does not add a namespaced-claim parser.

## Master encryption key

`MASTER_ENCRYPTION_KEY` is 32 random bytes, base64, used as an AES-256-GCM key-encryption key. Generate it on the VPS. Do not commit it, log it, or print it:

```text
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))"
```

The value belongs only in the production environment. Provider credentials are still not part of this phase.

## Live discovery

No production `AUTH_ISSUER` was supplied. The tenant's `/.well-known/openid-configuration` and JWKS URL were not requested. That is absence, not `AUTH_CONFIGURATION_MISMATCH`.

Hostinger, Apache, DNS, and n8n were not changed.

## Report

OIDC PROVIDER: Auth0

OIDC DISCOVERY: FAIL

ISSUER: FAIL

JWKS: FAIL

AUTHORIZATION ENDPOINT: FAIL

TOKEN ENDPOINT: FAIL

RESOURCE/AUDIENCE: PASS

JWT VALIDATION: PASS

FAIL-CLOSED AUTH: PASS

MASTER ENCRYPTION KEY: REQUIRES PRODUCTION SECRET

AUTH TESTS: PASS

BUILD: PASS

TYPECHECK: PASS

LINT: PASS

HOSTINGER: NOT TOUCHED

N8N: NOT TOUCHED

FINAL STATUS: BLOCKED
