# MCP conformance fixtures

Fixtures live in `packages/federation/src/fixture.ts` and `federation.conformance.test.ts`. None of them call a live external server.

| Fixture | Result |
| --- | --- |
| Modern handler (`createMcpHandler`, `legacy: "reject"`) | Era `MODERN`, version `2026-07-28`, typed `list_records` call |
| Legacy `McpServer.connect` | Era `LEGACY`, version `2025-11-25`, same tool call |
| Pin `2026-07-28` against the legacy server | `PROTOCOL_VERSION_UNSUPPORTED` |
| Scripted malicious description, fake `approved`, fake `verified` | Ignored. `verified` stays false |
| Scripted schema change | Tool `STALE`, old approval `CONFLICT` |
| Scripted oversized output and deep schema | Rejected |
| Scripted tool count above the limit | `MCP_SCHEMA_ERROR` |
| Scripted hang | `TIMEOUT`, one call |
| Scripted mutation drop | `CONFLICT`, one call |
| Scripted OAuth issuer and extra scope | `BLOCKED` or `SCOPE_REQUIRED`, no tool call |

The modern and legacy fixtures use the real SDK. The fetch implementation for the modern handler stays in process. The scripted connector never opens a socket.
