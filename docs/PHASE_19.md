# Phase 19 — External MCP Federation

Phase 19 lets Super MCP act as an MCP client. An external server stays untrusted. Discovery does not grant trust, and trust does not grant execution.

The call path is:

1. A registered Super MCP tool is invoked through `ToolExecutor`.
2. Authorization and the existing policy engine run before the handler.
3. `FederationService` checks the tenant, server, schema, risk, approval, and rate limit.
4. `SdkFederationConnector` sends one Streamable HTTP call.
5. The result is bounded, labeled untrusted, audited, and left unverified unless a later phase adds an independent read.

There is no `mcp.proxy` tool and no gateway shortcut to `callTool`.

The published TypeScript SDK in this repository is `@modelcontextprotocol/sdk` 1.32.0. A successful session records protocol `2025-11-25`. The 2026-07-28 specification line is not negotiated, because that version is not in the SDK's supported list. An unsupported version fails closed.

See the companion documents:

- `docs/MCP_FEDERATION.md`
- `docs/MCP_FEDERATION_PROTOCOL.md`
- `docs/MCP_FEDERATION_AUTH.md`
- `docs/MCP_FEDERATION_TRUST.md`
- `docs/MCP_FEDERATION_TOOLS.md`
- `docs/MCP_FEDERATION_POLICY.md`
- `docs/MCP_FEDERATION_SECURITY.md`
- `docs/MCP_FEDERATION_VERIFICATION.md`
- `docs/MCP_FEDERATION_LIMITATIONS.md`
