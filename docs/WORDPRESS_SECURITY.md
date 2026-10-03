# WordPress Vertical — Security

This document answers the five questions the Phase 8 review focuses on.

## 1. Pairing security

- Tokens are **cryptographically random** (256-bit), prefixed `smcp_pair_` for
  log-safe identification.
- Only a **sha256 hash** is persisted (`pairing_sessions.token_hash`); the
  plaintext token is returned to the user exactly once and never logged/stored.
- Tokens are **short-lived** (15 min default) and **single-use**: completion is a
  single atomic `UPDATE ... WHERE token_hash = $1 AND status = 'PENDING' AND
  expires_at > now()`. A second attempt matches zero rows → rejected.
- Tokens are **org-bound and connection-bound**: the session row carries
  `organization_id` and `connection_id`; activation checks the org matches.
- Tokens are **never placed in query strings** and **never logged**.

## 2. Connector trust boundary

- The connector performs **only** allowlisted ops (`site.info`, `health.check`,
  `repair.apply` with allowlisted actions). There is **no** arbitrary PHP/SQL/
  shell/filesystem/HTTP capability.
- Every connector call is **HMAC-signed** with **constant-time** verification,
  **timestamp** bounds, and **nonce** replay protection.
- The durable connector secret is minted server-side, stored via the
  **envelope-encrypted, tenant-AAD-bound** `CredentialVault` (`PgVaultStore`),
  and never displayed after pairing.

## 3. Mutation approval

- `wordpress.repair.apply` is `HIGH` risk and `requiresApproval: true`. The
  `DefaultPolicyEngine` returns `REQUIRE_APPROVAL`; the `ToolExecutor` throws
  `APPROVAL_REQUIRED` unless `context.approval.approved` is set.
- Mutations flow through the full pipeline:
  authorize → validate → policy → connection → scope → provider → **approval** →
  execute → verify → audit. There is no handler path that bypasses it.
- The internal `wordpress.repair` permission gates who may even request a repair;
  the connection must also hold the `wp.repair` scope.

## 4. Independent verification

- After a repair mutates state, verification **re-reads live health from the
  site** and checks that the targeted health check now passes
  (`isCheckResolved`). It **never** trusts the repair response.
- A **successful HTTP response is not sufficient proof**: the e2e test
  "independent verification catches a lying connector" drives a connector that
  reports `applied: true` but changes nothing — the executor's `verify` hook
  re-reads state and the execution fails with `VERIFICATION_FAILED`.
- `wordpress.repair.verify` is a standalone read-only tool for re-confirming an
  end-state later.

## 5. Bypass paths — audited and closed

| Potential bypass | Mitigation |
| --- | --- |
| Call a tool handler directly | Tools are only reachable via `ToolExecutor`; handlers are closures with no external entry point |
| Skip approval on repair | Policy engine + executor enforce `APPROVAL_REQUIRED`; HIGH risk cannot self-approve |
| Cross-tenant connection access (IDOR) | Tenant-scoped reads (RLS / org filter); another org's connection id resolves to `NOT_FOUND` |
| Trust a lying connector | Response signatures verified; mutations independently re-verified |
| SSRF to internal services | `assertSafeUrl` blocks private/loopback/link-local/metadata; redirects disabled; no generic `fetch(url)` tool |
| Replay a captured request/response | Nonce reservation (requests) + request-nonce binding (responses) + timestamp skew |
| Reuse / forge a pairing token | Hashed at rest, single-use atomic consume, org/connection bound, short TTL |
| Read a secret from another tenant | Vault AAD binding + explicit org check on reveal (tested) |

## Known limitations / follow-ups

- Connector-initiated rollback ops are not yet implemented; `repair.apply`
  therefore reports `supportsRollback: false` honestly. Plans still record each
  action's reversibility.
- PHP exact-body emission (`rest_pre_serve_request`) should be finalized before
  production use (see protocol doc).
- Pairing endpoints are unauthenticated by design (token/HMAC are the auth);
  production should add rate limiting at the edge.
