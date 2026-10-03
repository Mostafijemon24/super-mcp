# Phase 8 — WordPress Vertical Slice

The first complete production vertical:
**Pairing → Website MCP → Health → Diagnose → Repair → Verify → Audit**, built on
top of the Phase 1–7 foundation without rewriting it.

## What was added

New packages:
- `@super-mcp/connector-protocol` — versioned HMAC envelope (sign/verify,
  nonce replay, timestamp skew).
- `@super-mcp/wordpress` — provider, connector client, service, diagnosis, 7
  tools, scopes.

New connectors:
- `connectors/wordpress-reference` — protocol-complete, stateful TS connector for
  tests.
- `connectors/wordpress` — production WordPress plugin (PHP), dumb executor only.

Extended (not replaced):
- `@super-mcp/core` — richer error taxonomy (`REMOTE_ERROR`, `TIMEOUT`,
  `PARTIAL_FAILURE`, `CONNECTION_REVOKED`, `REQUIRES_INPUT`,
  `CONNECTOR_UPGRADE_REQUIRED`).
- `@super-mcp/security` — `assertSafeUrl` SSRF guard.
- `@super-mcp/connections` — pairing-token primitives.
- `@super-mcp/authorization` — WordPress permissions.
- `@super-mcp/database` — migration `0002` (`pairing_sessions` + connector
  columns), WP/pairing repositories, `ConnectorAdminRepository`, `PgVaultStore`.
- `apps/mcp-gateway` — WordPress composition root + `/connector/v1/pair` and
  `/connector/v1/heartbeat` endpoints + DB-backed `ConnectionChecker`/`Auditor`.

## Review focus — answers

See [`WORDPRESS_SECURITY.md`](./WORDPRESS_SECURITY.md) for detail.

1. **Pairing security** — random, hashed-at-rest, short-lived, single-use
   (atomic), org/connection-bound tokens; never logged.
2. **Connector trust boundary** — allowlisted ops only; HMAC + replay protection;
   no arbitrary execution; no server intelligence in the connector.
3. **Mutation approval** — `repair.apply` is HIGH + `requiresApproval`; enforced
   by policy engine + executor; permission + scope gated.
4. **Independent verification** — repairs re-read live state; a lying connector is
   caught (`VERIFICATION_FAILED`); HTTP 200 is never treated as proof.
5. **Bypass paths** — enumerated and closed (executor-only tool access, IDOR →
   `NOT_FOUND`, SSRF blocked, replay blocked, cross-tenant vault reveal blocked).

## Tests

| Suite | Coverage |
| --- | --- |
| `connector-protocol/protocol.test.ts` | signing round-trip, tamper, wrong secret, path mismatch, expiry, replay, version |
| `security/ssrf.test.ts` | private/loopback/link-local/metadata, DNS-rebinding, scheme, malformed |
| `connections/pairing.test.ts` | token entropy, hash-only storage, uniqueness, TTL, shape, constant-time compare |
| `wordpress/connector-client.test.ts` | SSRF block, http block, signed round-trip, tampered/unsigned response |
| `wordpress/wordpress.e2e.test.ts` | full slice, approval gate, lying-connector verification, IDOR, single-use, expiry, no-silent-guess, connection-required |
| `wordpress/wordpress.db.test.ts` | real Postgres: pairing + vault + connector, atomic single-use, cross-tenant vault isolation |

## Quality gate

`pnpm -r build`, `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test` all pass;
migration `0002` applies cleanly; gateway boots with the WordPress vertical and
rejects bogus pairing/heartbeat attempts with typed errors.

## Follow-ups

- Connector rollback ops (currently `supportsRollback: false`, honest).
- PHP exact-body emission for response signing.
- Edge rate limiting on connector endpoints.
