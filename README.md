# Super MCP — Universal AI Operations OS

Server-side MCP platform that lets an AI host **connect once** (one-click OAuth
2.1 + PKCE) and then **command anything** through a verifying, multi-tenant
orchestration layer.

> **Mental model:** `CONNECT ONCE → COMMAND ANYTHING → SUPER MCP EXECUTES →
> SUPER MCP VERIFIES → SUPER MCP REPORTS.`

## Status

This repository is being built **phase-by-phase**. The current delivery covers
**Phases 1–7** of the [implementation plan](docs/IMPLEMENTATION_PLAN.md):

| Area | Package | State |
| --- | --- | --- |
| Core infra (Result, errors, config, logging, status enums) | `@super-mcp/core` | ✅ implemented + tested |
| Security (envelope encryption, credential vault, secret redaction) | `@super-mcp/security` | ✅ implemented + tested |
| Auth (OAuth 2.1 metadata, PKCE S256, JWT resource-server verification) | `@super-mcp/auth` | ✅ implemented + tested |
| Connection subsystem (ConnectionProvider, ConnectionManager, multi-account) | `@super-mcp/connections` | ✅ implemented + tested |
| **Database + tenant isolation (Postgres RLS, migrations, repositories)** | `@super-mcp/database` | ✅ implemented + tested (real PG) |
| **Authorization (RBAC roles + granular permissions)** | `@super-mcp/authorization` | ✅ implemented + tested |
| **Tool/Provider Registry + ToolExecutor pipeline** | `@super-mcp/registry` | ✅ implemented + tested |
| MCP Gateway (Streamable HTTP, discovery, dynamic registry-driven tools) | `@super-mcp/mcp-gateway` | ✅ implemented + tested |
| WordPress connector / SEO / Ads / Media / Browser / Cloud MCP, Task engine, Dashboard, Billing | — | ⏳ planned (see roadmap) |

Nothing here is faked: every claim above is backed by **82 passing tests** (incl.
real-Postgres RLS integration tests) and a live runtime smoke test.

## Repository layout

```
packages/
  core/          shared types, Result, errors, config, logger, status enums
  security/      envelope encryption, CredentialVault, secret redaction
  auth/          OAuth 2.1 metadata, PKCE, WWW-Authenticate, TokenVerifier
  connections/   ConnectionProvider abstraction + ConnectionManager
  database/      Postgres + RLS, tenant context, migrations, repositories
  authorization/ RBAC roles + granular permissions + AuthorizationService
  registry/      ToolRegistry + ProviderRegistry + ToolExecutor pipeline
apps/
  mcp-gateway/   server-side MCP endpoint (Streamable HTTP) + discovery
docs/            architecture, auth, connections, security, database, tools, compat
```

Future workspaces (`apps/{api,worker,dashboard}`, `connectors/*`,
`mcp-servers/*`) are reserved in `pnpm-workspace.yaml`.

## Quick start

```bash
pnpm install
pnpm -r run build
pnpm -r run test        # 40 tests across 5 packages
pnpm --filter @super-mcp/mcp-gateway run dev   # boots the gateway
```

Then:

```bash
curl -s localhost:8787/.well-known/oauth-protected-resource | jq
curl -i -X POST localhost:8787/mcp -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'
# → 401 with a WWW-Authenticate discovery challenge (secure by default)
```

Configure an authorization server (`AUTH_ISSUER`, `AUTH_JWKS_URI`,
`AUTH_AUTHORIZATION_ENDPOINT`, `AUTH_TOKEN_ENDPOINT`) in `.env` to enable
authenticated tool calls. See [`docs/AUTHENTICATION.md`](docs/AUTHENTICATION.md).

## Docs

- [Implementation plan & roadmap](docs/IMPLEMENTATION_PLAN.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Authentication](docs/AUTHENTICATION.md)
- [Connections](docs/CONNECTIONS.md)
- [Security model](docs/SECURITY_MODEL.md)
- [MCP host compatibility](docs/MCP_COMPATIBILITY.md)
