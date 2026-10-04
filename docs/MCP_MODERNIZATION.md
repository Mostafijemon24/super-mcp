# MCP SDK modernization

| | Previous | Current |
| --- | --- | --- |
| Federation client | `@modelcontextprotocol/sdk` 1.32.0 | `@modelcontextprotocol/client` 2.3.0 |
| Federation fixtures | v1 `McpServer` | `@modelcontextprotocol/server` 2.3.0 |
| Gateway inbound server | `@modelcontextprotocol/sdk` `^1.12.1` | `@modelcontextprotocol/sdk` 1.32.0 exact |

Versions are exact. Federation does not use `latest` or a caret.

## Why

SDK 2.3.0 is the stable line published for the `2026-07-28` specification. It negotiates eras: `server/discover` for modern sessions and `initialize` for legacy sessions. The v1 client could not offer `2026-07-28`.

## Breaking changes inside the adapter

- `Client.connect` no longer takes a result schema argument on `callTool`. The adapter calls `callTool(params, options)`.
- Negotiated version comes from `getNegotiatedProtocolVersion()` and the era from `getProtocolEra()`. The old client always stored `2025-11-25` after a successful connect.
- Tool input schemas in fixtures use `fromJsonSchema`. Zod 3 schemas are not accepted by the v2 server.

## Isolation

SDK imports live in `packages/federation/src/mcp/adapter.ts` and the fixtures. `FederationService` sees `FederationConnection` only.

## Not in this phase

The gateway is still the v1 server. Zod 4 is not a workspace dependency. There is no MCP marketplace, no stdio child process, and no generic proxy.
