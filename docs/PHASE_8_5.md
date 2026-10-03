# Phase 8.5 — Hardening + Protocol Freeze

Goal: before adding the next 10–20 providers, harden the WordPress reference
vertical and **freeze** the contracts every future provider will copy. No new
provider work; this phase makes the reference safe to copy.

## What shipped

### 1. PHP connector exact-body hashing
`connectors/wordpress/includes/class-rest.php` now emits responses via
`rest_pre_serve_request`, writing the **exact bytes** that were hashed and
signed. Previously WordPress re-serialized the response data (different
escaping/ordering), which could desync the HMAC body hash from the transmitted
bytes. The hashed bytes now equal the transmitted bytes.

### 2. Pairing endpoint edge rate limiting
New `apps/mcp-gateway/src/rate-limit.ts`:
- `FixedWindowRateLimiter` — per-key request cap per window.
- `FailureThrottle` — after N failures in a window, block the key for a cool-down.
- `ConnectorRateLimit` + `defaultConnectorRateLimit()` (env-driven defaults).

Wired into `apps/mcp-gateway/src/app.ts` for the unauthenticated connector
endpoints (the one-time token is the credential, so the edge must defend it):
- `/connector/v1/pair`: per-IP request limit **and** failed-attempt throttle.
  Success resets the throttle; failures are recorded.
- `/connector/v1/heartbeat`: per-connection (fallback per-IP) request limit.
- Blocks return `429` with a `Retry-After` header and
  `{ code: "RATE_LIMITED", message, retryAfterSeconds }`.
- `app.set("trust proxy", TRUST_PROXY)` honored so real client IPs are used
  behind a load balancer.

Tests: `apps/mcp-gateway/src/rate-limit.test.ts` (unit + supertest integration
for pairing request-limit, failed-attempt throttle, and heartbeat limit).

### 3. Connector protocol formalized + FROZEN
`docs/CONNECTOR_PROTOCOL.md` — the stable v1 contract: protocol version, request
& response envelopes, signing, nonce, timestamp, body hash, frozen error codes,
capabilities, heartbeat, pairing, revocation, and version compatibility. Backed
in code by `@super-mcp/connector-protocol` constants:
`SUPPORTED_PROTOCOL_VERSIONS`, `CONNECTOR_CAPABILITIES`, `CONNECTOR_ERROR_CODES`.

### 4. Deterministic connector version compatibility
`packages/connector-protocol/src/version.ts`:
- version in supported set → **OK**
- major below minimum → `CONNECTOR_UPGRADE_REQUIRED` (426)
- missing / malformed / major above maximum / unknown →
  `PROTOCOL_VERSION_UNSUPPORTED` (505)

`verifyRequest` uses `assertProtocolCompatibility` (throws typed `AppError`);
`verifyResponse` uses `checkProtocolCompatibility`. New error code
`PROTOCOL_VERSION_UNSUPPORTED` added to `@super-mcp/core`. Capability negotiation
added to the WordPress service (`assertCapability` →
`CAPABILITY_NOT_SUPPORTED`), advertised at pairing and in `site.info`.
Tests: `packages/connector-protocol/src/version.test.ts` + protocol tests;
WordPress e2e capability-negotiation test.

### 5. Reference Provider Contract (golden) frozen
`docs/REFERENCE_PROVIDER_CONTRACT.md` — the mandatory pipeline
`Provider → Connection → Registry → Authorization → Policy → Approval → Execute
→ Verify → Audit`, the two connection shapes (connector-based like WordPress vs
OAuth-API-based like the upcoming Google Ads), a per-provider building-block map,
and a step-by-step new-provider checklist. WordPress is the worked example.

## Verification

- `pnpm -r build` ✅   `pnpm -r lint` ✅   `pnpm -r test` ✅ (**140 tests**).
- PHP: `php -l` clean on changed files.
- Runtime smoke (gateway booted with WP vertical):
  - bogus pairing token → `403`
  - heartbeat with non-UUID connection → `403` (not 500)
  - 5 failed pairings (threshold 5) → subsequent requests `429` with
    `Retry-After: 600`.

## New env (see `.env.example`)

`TRUST_PROXY`, `WP_PAIR_RATE_LIMIT`, `WP_PAIR_RATE_WINDOW_MS`,
`WP_PAIR_FAIL_THRESHOLD`, `WP_PAIR_FAIL_WINDOW_MS`, `WP_PAIR_FAIL_BLOCK_MS`,
`WP_HEARTBEAT_RATE_LIMIT`, `WP_HEARTBEAT_RATE_WINDOW_MS`.

## Next

Phase 9 — Google Ads, built against the frozen Reference Provider Contract as an
OAuth-API-based provider (no website connector): MCC/multi-account + customer-ID
resolution, OAuth scopes, campaign/budget mutation approval, API quota handling,
and read-after-write verification.
