# MCP Host Compatibility Matrix

Super MCP is **standards-first** (spec §50, §194). The table below reflects the
architecture's intended support. We **never claim unsupported functionality**
(§193, §225): entries marked ⏳ are architectural targets, not shipped
integrations, until verified end-to-end against the host.

> Update this document whenever an integration changes (§194). Host capabilities
> (OAuth support, remote MCP, one-click UI, write actions) evolve independently of
> Super MCP, so verify against the host's current docs before flipping a cell.

| Host | Transport | OAuth | PKCE | Auto Discovery | One-Click | Remote MCP | Write Actions | Limitations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Cursor** | Streamable HTTP | ✅ | ✅ | ✅ (401→metadata) | ✅ target | ✅ | ✅ | verify current connector UI |
| **ChatGPT / OpenAI** | Streamable HTTP | ✅ | ✅ | ✅ | ✅ where supported | ✅ | ✅ | server MUST enforce authz per request |
| **Codex** | Streamable HTTP | ✅ | ✅ | ✅ | ✅ target | ✅ | ✅ | — |
| **Claude-compatible** | Streamable HTTP | ✅ | ✅ | ✅ | ◑ varies | ✅ | ✅ | depends on client build |
| **Gemini-compatible** | Streamable HTTP | ✅ | ✅ | ✅ | ◑ varies | ✅ | ✅ | depends on environment |
| **VS Code / Copilot** | Streamable HTTP / stdio | ✅ | ✅ | ✅ | ◑ | ✅ | ✅ | — |
| **Generic / custom MCP client** | Streamable HTTP / stdio | ✅ | ✅ | ✅ | ❌ (fallback) | ✅ | ✅ | use copy-URL fallback (§21) |

Legend: ✅ supported / targeted · ◑ partial or host-dependent · ❌ not available ·
⏳ planned.

## Connection UX targets (§226)

- **Cursor** — `Connect Cursor` → OAuth → Authorize → Connected
- **ChatGPT/OpenAI** — `Connect` → OAuth → Authorize → Connected
- **Codex** — `Connect Codex` → Authorize → Connected
- **Hosts without native one-click** — `Copy MCP URL` → paste in host → OAuth
  opens automatically → Authorize → Connected

In every case, **permanent API-key copy-paste is not a normal workflow.**

## What is verified today

- Discovery documents (`/.well-known/oauth-protected-resource`,
  `/.well-known/oauth-authorization-server`) serve correct metadata.
- Tokenless/invalid `/mcp` requests return a discovery-capable 401 challenge.
- `tools/list` and `tools/call` work against `system.version`, `system.selfTest`,
  `system.whoami` via an in-memory MCP client (contract test).

Full per-host end-to-end connection tests (§146–152) arrive with the dashboard
and connector phases.
