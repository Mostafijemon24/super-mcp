# Phase 21 — MCP modernization

Phase 21 moves the external federation client to `@modelcontextprotocol/client` 2.3.0 and `@modelcontextprotocol/server` 2.3.0. Those packages are the stable v2 line and implement protocol revision `2026-07-28`.

The previous federation client used `@modelcontextprotocol/sdk` 1.32.0 and could only complete the `2025-11-25` initialize handshake. That package is no longer a federation dependency.

Super MCP's own inbound gateway still serves with `@modelcontextprotocol/sdk` 1.32.0, pinned exactly. The v2 server package requires Zod 4 and a different registration API. Moving the gateway in the same change would rewrite the control-plane server. The federation adapter is the completed migration. The gateway pin is the compatibility boundary, not a second client implementation.

## Negotiation

The client offers `2026-07-28` and, when legacy is allowed, the SDK's 2025-era versions. `versionNegotiation.mode` is `auto` unless `allowLegacyProtocol` is false, in which case the client pins `2026-07-28` and does not fall back.

A successful session stores:

- `protocolVersion`
- `protocolEra` (`MODERN` or `LEGACY`)
- `sdkVersion` (`2.3.0` for a real session)
- `transport` (`streamable-http`)
- `negotiatedAt`

A legacy result is audited as `NEGOTIATED LEGACY <version>`. It is not recorded as modern.

An unsupported or unpinned server fails with `PROTOCOL_VERSION_UNSUPPORTED` before tool execution.

## What did not move

Authorization, policy, approval, `ToolExecutor`, the credential vault, verification, audit, and RLS stay in charge. The adapter does not add a raw call, a proxy, or a caller-selected endpoint.
