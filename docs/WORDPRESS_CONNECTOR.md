# WordPress Connector

The WordPress vertical is the **reference implementation** of the Super MCP
provider pattern (Phase 8, spec §8). Every future provider (Google Ads, Meta,
SEO, GitHub, Cloud, Media) follows the same shape:

```
Provider → Connection → Registry → Executor → Policy → Verify → Audit
```

## Components

| Layer | Package | Responsibility |
| --- | --- | --- |
| Wire protocol | `@super-mcp/connector-protocol` | Versioned HMAC envelope: canonical signing, timestamp + nonce replay protection |
| SSRF guard | `@super-mcp/security` (`assertSafeUrl`) | Blocks private/loopback/link-local/metadata destinations; https-only by default |
| Pairing tokens | `@super-mcp/connections` (`pairing.ts`) | Short-lived, single-use, hashed-at-rest one-time codes |
| Persistence | `@super-mcp/database` | `pairing_sessions`, connector columns, `PgVaultStore`, owner/app role split |
| Brain | `@super-mcp/wordpress` | Provider, connector client, service, diagnosis, 7 tools |
| Reference connector | `connectors/wordpress-reference` | Protocol-complete, stateful TS connector for tests |
| Production connector | `connectors/wordpress` | Real WordPress plugin (PHP), dumb executor only |

## The trust boundary

The connector is a **thin, dumb executor**. It contains **no** Super MCP
intelligence: no AI/LLM calls, no diagnosis logic, no planning. It exposes only a
fixed, allowlisted set of operations and performs **no** arbitrary PHP eval,
shell execution, arbitrary SQL, arbitrary filesystem writes, or HTTP proxying.

All reasoning — diagnosis, repair planning, and **independent** verification —
lives server-side in `WordPressService`.

## Lifecycle

1. **Pair** — A dashboard user (`wordpress.connect` permission) calls
   `beginPairing`, which creates a `PAIRING` connection and a one-time token. The
   user pastes the token into the WordPress plugin, which exchanges it at
   `POST /connector/v1/pair` for a durable connector secret (returned once,
   stored in the vault, never displayed again).
2. **Website MCP** — Tools are registered in the dynamic `ToolRegistry` and
   invoked through the `ToolExecutor` pipeline only.
3. **Health / Diagnose** — Read-only tools gather live evidence and derive
   findings.
4. **Repair plan / apply** — `repair.apply` is HIGH-risk, approval-gated, and
   runs exactly one allowlisted action.
5. **Verify** — Repairs are verified by **independently re-reading live state**,
   never by trusting the connector's own response.
6. **Audit** — Every execution is recorded to the append-only audit log.

See [`WORDPRESS_PROTOCOL.md`](./WORDPRESS_PROTOCOL.md),
[`WORDPRESS_SECURITY.md`](./WORDPRESS_SECURITY.md), and
[`WORDPRESS_OPERATIONS.md`](./WORDPRESS_OPERATIONS.md).
