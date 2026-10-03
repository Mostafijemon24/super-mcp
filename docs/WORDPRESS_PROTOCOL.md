# WordPress Connector Protocol (v1)

A versioned, signed request/response protocol between the Super MCP gateway and a
WordPress connector. Implemented identically in TypeScript
(`@super-mcp/connector-protocol`) and PHP (`connectors/wordpress`).

## Versioning

- `X-SMCP-Version: 1`. The gateway rejects unknown versions with
  `CONNECTOR_UPGRADE_REQUIRED` (HTTP 426) rather than mis-signing.

## Canonical strings

Fields are newline-joined in a fixed order with a domain separator. Both sides
MUST reproduce these byte-for-byte.

**Request** (`SMCP/1/REQUEST`):
```
SMCP/1/REQUEST
<version>
<METHOD>
<path>            # URL path only, no query
<connectionId>
<timestamp>       # unix seconds
<nonce>
<bodyHash>        # sha256 hex of the raw body
```

**Response** (`SMCP/1/RESPONSE`):
```
SMCP/1/RESPONSE
<version>
<connectionId>
<timestamp>
<requestNonce>    # binds the response to its request
<status>
<bodyHash>
```

`signature = base64url( HMAC-SHA256( secret, canonical ) )`.

## Headers

| Header | Meaning |
| --- | --- |
| `X-SMCP-Version` | protocol version |
| `X-SMCP-Connection` | connection id (key id) |
| `X-SMCP-Timestamp` | unix seconds |
| `X-SMCP-Nonce` | per-request nonce (requests only) |
| `X-SMCP-Signature` | base64url HMAC |

## Verification rules

1. **Version** must be supported.
2. **Timestamp** must be within ±300s (`DEFAULT_MAX_SKEW_SECONDS`).
3. **Signature** is compared in **constant time** (`timingSafeEqual`).
4. **Nonce** is reserved exactly once (requests), after the signature is proven
   valid, giving replay protection without a store-exhaustion vector.
5. Responses additionally bind to the originating **request nonce**, so a
   captured response cannot be replayed against a different request.

## Directions

- **Gateway → connector** (`/wp-json/super-mcp/v1/execute`): gateway signs the
  request; connector verifies, executes an allowlisted op, and signs the
  response; gateway verifies the response before trusting its body.
- **Connector → gateway** (`/connector/v1/heartbeat`): connector signs; gateway
  verifies with the connection secret + replay protection.
- **Pairing** (`/connector/v1/pair`): authenticated by the one-time token itself
  (no HMAC yet — the secret is being established).

## Exact-body note (PHP)

The HMAC covers the exact transmitted bytes. A production plugin should emit the
exact serialized JSON it hashed (e.g. via `rest_pre_serve_request`) so the
gateway's `bodyHash` matches. The TypeScript reference connector already signs
the exact bytes it returns.
