# Connector Protocol — v1 (FROZEN)

Status: **FROZEN** as of Phase 8.5. Changes to the canonicalization, header set,
or error codes constitute a new protocol version. Implemented identically in
`@super-mcp/connector-protocol` (TypeScript) and `connectors/wordpress` (PHP).

This is the stable contract that every connector (WordPress today; others later)
MUST implement.

---

## 1. Protocol version

- Current: `1`. Header `X-SMCP-Version`.
- Supported set: `SUPPORTED_PROTOCOL_VERSIONS = ["1"]`.
- See §12 for compatibility resolution.

## 2. Request envelope (gateway → connector)

- `POST <site>/wp-json/super-mcp/v1/execute`
- Headers: `X-SMCP-Version`, `X-SMCP-Connection`, `X-SMCP-Timestamp`,
  `X-SMCP-Nonce`, `X-SMCP-Signature`, `Content-Type: application/json`.
- Body: `{ "op": "<operation>", "params": { ... } }`.

## 3. Response envelope (connector → gateway)

- Success: `{ "ok": true, "data": { ... } }`
- Error: `{ "ok": false, "error": { "code": "<CODE>", "message": "<text>" } }`
- Headers: `X-SMCP-Version`, `X-SMCP-Connection`, `X-SMCP-Timestamp`,
  `X-SMCP-Signature`.
- The response signature binds to the **request nonce** (§5). A 2xx status is
  **never** sufficient proof of success — the gateway verifies the signature and
  the `ok` flag, and (for mutations) independently re-verifies live state.
- Bodies MUST be emitted as the **exact bytes** that were hashed/signed
  (PHP uses `rest_pre_serve_request`).

## 4. Signing

- `signature = base64url( HMAC-SHA256( secret, canonical ) )`.
- Verification is **constant-time** (`timingSafeEqual` / `hash_equals`).
- Canonical strings (newline-joined, fixed order, domain-separated):

**Request** (`SMCP/1/REQUEST`):
```
SMCP/1/REQUEST
<version>
<METHOD>
<path>          # URL path only, no query
<connectionId>
<timestamp>
<nonce>
<bodyHash>
```

**Response** (`SMCP/1/RESPONSE`):
```
SMCP/1/RESPONSE
<version>
<connectionId>
<timestamp>
<requestNonce>
<status>
<bodyHash>
```

## 5. Nonce (replay protection)

- Per-request, cryptographically random (`X-SMCP-Nonce`).
- Reserved **exactly once** within the skew window, **after** the signature is
  validated (prevents store-exhaustion). A replay is rejected `UNAUTHORIZED`
  (`reason: replay`).
- Responses bind to the request nonce, so a captured response cannot be replayed
  against a different request.

## 6. Timestamp

- Unix seconds (`X-SMCP-Timestamp`), validated within ±`300s`
  (`DEFAULT_MAX_SKEW_SECONDS`). Outside the window → `UNAUTHORIZED`
  (`reason: skew`).

## 7. Body hash

- `bodyHash = sha256_hex( raw_body )` over the exact transmitted bytes.

## 8. Error codes (connector error envelope)

Frozen set (`CONNECTOR_ERROR_CODES`): the only codes a connector may return.

| Connector code | Maps to AppError |
| --- | --- |
| `INVALID` | `VALIDATION` (422) |
| `NOT_SUPPORTED` | `CAPABILITY_NOT_SUPPORTED` (400) |
| `UNAUTHORIZED` | `UNAUTHORIZED` (403) |
| `UPGRADE_REQUIRED` | `CONNECTOR_UPGRADE_REQUIRED` (426) |
| `RATE_LIMITED` | `RATE_LIMITED` (429) |
| `INTERNAL` | `REMOTE_ERROR` (502) |

## 9. Capabilities

- A connector advertises capabilities at pairing and in `site.info`
  (`CONNECTOR_CAPABILITIES`): `site.info`, `health.check`, `repair.apply`,
  `heartbeat`.
- Capabilities are **negotiated, not assumed**. Requesting an op whose capability
  was not advertised fails deterministically with `CAPABILITY_NOT_SUPPORTED`.

## 10. Heartbeat (connector → gateway)

- `POST <gateway>/connector/v1/heartbeat`, HMAC-signed as a request (§4) with
  replay protection. Body: `{ "connectorVersion": "<x.y.z>" }`.
- Rate limited per connection/IP (Phase 8.5).

## 11. Pairing (connector → gateway)

- `POST <gateway>/connector/v1/pair`, authenticated by the **one-time token**
  (the durable secret does not yet exist).
- Request: `{ "token", "site": { connectorVersion, wpVersion?, phpVersion?,
  siteIdentity?, capabilities? } }`.
- Response: `{ connectionId, secret, protocolVersion, scopes, capabilities }`.
  The `secret` is returned **once** and stored server-side in the envelope vault.
- Tokens: random, hashed-at-rest, short-lived, single-use (atomic), org- and
  connection-bound. Rate limited + failure-throttled at the edge.

## 12. Version compatibility

Deterministic resolution of an advertised version (see `version.ts`):

| Condition | Outcome |
| --- | --- |
| version ∈ supported set | **OK** |
| major < min supported | `CONNECTOR_UPGRADE_REQUIRED` (426) — upgrade the connector |
| version missing / malformed / major > max / unknown | `PROTOCOL_VERSION_UNSUPPORTED` (505) |

```
Super MCP
   ↓ speaks
Connector Protocol 1.x   ← frozen contract (this document)
   ↓ implemented by
WordPress Connector 1.x  (and future connectors)
```

## 13. Revocation

- A connection may be moved out of `CONNECTED` (e.g. `DISCONNECTED`/revoked).
  Subsequent signed requests/heartbeats for it fail `CONNECTION_REVOKED` (403).
- Destroying the connection's vault credential renders its secret unusable; any
  further signed traffic fails signature/credential checks.
- Pairing-session revocation: a `PENDING` session can be revoked before use; a
  consumed/expired/revoked token can never activate a connection.
