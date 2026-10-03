# Connections

The connection/authorization architecture is a **first-class subsystem**, not a
bolt-on (spec §8). Its goal: **one-click / zero-hassle where the host supports
it, and a minimum-step OAuth fallback everywhere else** — never routine manual
token copy-paste (§7, §21, §227, RULE 15).

## Core abstraction — `ConnectionProvider` (§12)

Every integration implements a single interface so provider-specific OAuth logic
stays out of the agent/orchestration core:

```ts
interface ConnectionProvider {
  id; displayName; defaultScopes;
  buildAuthorizationUrl(input): AuthorizationRedirect;
  exchangeCode(input): Promise<TokenSet>;
  refresh(tokenSet): Promise<TokenSet>;
  revoke(tokenSet): Promise<void>;
  discoverAccount(tokenSet): Promise<ConnectionAccount>;
  healthCheck(tokenSet): Promise<HealthResult>;   // a REAL authorized call (§33)
}
```

`OAuthConnectionProvider` is a ready base class implementing the generic
OAuth 2.1 + PKCE authorization-code flow (incl. refresh-token rotation and
best-effort revocation). Concrete providers only supply `discoverAccount` and a
real `healthCheck`.

## `ConnectionManager` — the lifecycle engine

| Method | Spec | Behavior |
| --- | --- | --- |
| `beginConnection` | §9 | creates PKCE pair + opaque `state`, stores single-use pending record (10-min TTL), returns the authorization URL |
| `completeConnection` | §19 | consumes `state` (replay-protected), exchanges code w/ PKCE, discovers account, stores **encrypted** tokens, creates a `CONNECTED` record |
| `testConnection` | §33 | performs a real authorized op, updates health/status |
| `refreshConnection` / `getAccessToken` | §28, §36 | refreshes near expiry, rotates the stored credential |
| `listAccounts` | §29, §31 | multiple accounts per provider, independently selectable |
| `disconnect` | §37–38 | revokes upstream, deletes the encrypted credential, removes connection state |

## Status lifecycle (§11)

`NOT_CONNECTED → CONNECTING → AUTHORIZING → CONNECTED → DEGRADED →
REAUTH_REQUIRED → EXPIRED → REVOKED → ERROR → DISCONNECTED`.

## Token storage (§35–36)

Tokens are serialized and stored only as **encrypted envelopes** in the
`CredentialVault`. The ciphertext is bound to `organizationId:connectionId` via
AAD, so a record cannot be replayed under another tenant. Rotation re-wraps the
envelope without exposing plaintext. Raw tokens never touch logs, MCP responses,
AI context, or task history (§69–70).

## Multi-account model (§29–31)

```
Google
 ├── Personal Account
 ├── Agency Account
 ├── Client A
 ├── Client B
 └── Client C
```

Each is a separate `Connection` row under the same `providerId`. A command like
"create a $3,000 campaign in Client B's Google Ads account" resolves the correct
account by matching account context + authorization + organization + tool scope.

## Health, repair & self-test (§32–34)

A connection surfaces: connected state, last verified, token status, provider
status, permissions, account, scopes, last error. `testConnection` runs an actual
authorized operation — presence of a token is **not** treated as health.

## Fallback for hosts without native connect UI (§21, §151)

`Copy MCP URL → paste into host → OAuth opens automatically → Authorize →
Connected`. Still no manual token copying — OAuth handles authentication.

## Tested behaviors

`packages/connections/src/connections.test.ts` covers: PKCE auth-URL
construction, full connect + encrypted storage, replay rejection, real health
self-test, multi-account, refresh + rotation, disconnect, and tenant isolation.
