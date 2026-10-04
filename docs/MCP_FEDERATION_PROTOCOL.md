# Federation protocol

The production transport is Streamable HTTP from `@modelcontextprotocol/sdk` 1.32.0.

`Client.connect` offers `LATEST_PROTOCOL_VERSION`, which in this SDK is `2025-11-25`. The SDK rejects a server version outside:

- `2025-11-25`
- `2025-06-18`
- `2025-03-26`
- `2024-11-05`
- `2024-10-07`

The client class does not expose the negotiated version after connect. Super MCP stores `2025-11-25` after a successful connect, because that is the only version the client offered and the SDK refused anything it does not support. A later SDK that negotiates a different supported version must be adopted deliberately. `2026-07-28` is not offered.

stdio and remote process execution are disabled. A registration with `transport: "stdio"` or a `command` is blocked. Super MCP does not pass `process.env` to an external process.

The HTTP client uses `redirectPolicy: "same-origin"` and `reconnectionOptions.maxRetries: 0`. `guardedFetch` checks every request and one same-host redirect with the existing SSRF guard, caps `content-length`, and does not disable TLS verification.

Health and connection tests use discovery. They do not call create, delete, or any other business tool.

Sessions are cached by `organizationId:federationServerId`. A refresh closes the session first so discovery sees the current tool list. Session ids are not returned to the model.
