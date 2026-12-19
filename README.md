<p align="center">
  <img src=".github/assets/banner.jpg" alt="Super MCP — connect once, command anything: a multi-tenant, verifying MCP operations platform" width="100%">
</p>

<h1 align="center">Super MCP</h1>

<p align="center">
  <b>A universal AI operations platform: an AI host connects once, then commands anything through a verifying, multi-tenant MCP gateway.</b>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-F97316" alt="MCP over Streamable HTTP">
  <img src="https://img.shields.io/badge/auth-OAuth%202.1%20%2B%20PKCE-0F766E" alt="OAuth 2.1 with PKCE">
  <img src="https://img.shields.io/badge/PostgreSQL-row--level%20security-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL row-level security">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/monorepo-pnpm-F69220?logo=pnpm&logoColor=white" alt="pnpm workspaces">
  <img src="https://img.shields.io/badge/tests-686%20passing-brightgreen" alt="686 tests passing">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-proprietary-red" alt="Proprietary licence"></a>
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#packages">Packages</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#testing">Testing</a> ·
  <a href="#docs">Docs</a>
</p>

---

> **Mental model:** `CONNECT ONCE → COMMAND ANYTHING → SUPER MCP EXECUTES → SUPER MCP VERIFIES → SUPER MCP REPORTS`

## How it works

```mermaid
flowchart LR
    H[AI host<br/>Claude · ChatGPT · IDE] -- "OAuth 2.1 + PKCE<br/>(one-click connect)" --> G[MCP Gateway]
    G --> A[AuthN + RBAC<br/>tenant context]
    A --> R[Tool registry<br/>+ ToolExecutor]
    R --> P[Planner + operations]
    P --> X[Providers<br/>WordPress · SEO · Ads · GitHub · Cloud · Browser]
    X --> V[Verify result]
    V --> G
```

Every tool call is authenticated, authorised against granular permissions, executed inside the caller's tenant (Postgres row-level security), verified, and reported back — credentials stay encrypted in a vault and secrets are redacted from logs.

## Packages

| Layer | Package | Purpose |
| --- | --- | --- |
| **Foundation** | `@super-mcp/core` | Result type, errors, config, logging, status enums |
| | `@super-mcp/security` | Envelope encryption, credential vault, secret redaction |
| | `@super-mcp/auth` | OAuth 2.1 metadata, PKCE S256, JWT resource-server verification |
| | `@super-mcp/authorization` | RBAC roles and granular permissions |
| | `@super-mcp/connections` | Connection providers and multi-account connection manager |
| | `@super-mcp/database` | PostgreSQL + RLS, tenant context, migrations, repositories |
| | `@super-mcp/registry` | Tool and provider registry, ToolExecutor pipeline |
| **Gateway** | `apps/mcp-gateway` | Server-side MCP endpoint (Streamable HTTP) with discovery |
| | `@super-mcp/federation` | Connects to other MCP servers and federates their tools, with risk scoring |
| | `@super-mcp/connector-protocol` | Signed, nonce-protected protocol for site-side connectors |
| **Orchestration** | `@super-mcp/planner` | Builds an execution graph for a request |
| | `@super-mcp/operations` | Operational health, rate limits and run tracking |
| **Providers** | `@super-mcp/wordpress` | WordPress operations (with `connectors/wordpress` plugin) |
| | `@super-mcp/seo` | SEO audits and fixes |
| | `@super-mcp/google-ads` · `@super-mcp/meta-ads` | Advertising accounts |
| | `@super-mcp/media` | Image generation and retrieval through pluggable providers |
| | `@super-mcp/browser` | Policy-controlled browser sessions, navigation, uploads and downloads |
| | `@super-mcp/github` | Repositories, issues and pull requests |
| | `@super-mcp/cloudflare` · `@super-mcp/aws` · `@super-mcp/cloud` | Cloud and DNS resources |
| | `@super-mcp/deployment` | Deployments, bindings and health checks |

The full phase-by-phase plan is in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Quick start

Requirements: Node.js 20+, pnpm 11 (`corepack enable`), PostgreSQL 15+ for the database package.

```bash
git clone https://github.com/Mostafijemon24/super-mcp.git
cd super-mcp
pnpm install
pnpm -r run build
pnpm --filter @super-mcp/mcp-gateway run dev     # boots the gateway on :8787
```

Then:

```bash
curl -s localhost:8787/.well-known/oauth-protected-resource | jq
curl -i -X POST localhost:8787/mcp -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'
# → 401 with a WWW-Authenticate discovery challenge (secure by default)
```

Configure an authorization server (`AUTH_ISSUER`, `AUTH_JWKS_URI`, `AUTH_AUTHORIZATION_ENDPOINT`, `AUTH_TOKEN_ENDPOINT`) in `.env` to enable authenticated tool calls — see [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md). Production deployment with Docker Compose is covered in [GO_LIVE_STEPS.md](GO_LIVE_STEPS.md) and [`deploy/`](deploy/).

## Testing

```bash
pnpm -r run test
```

**686 tests pass across 23 workspaces.** The `@super-mcp/database` suite runs real PostgreSQL RLS integration tests and is skipped automatically when no database is available.

## Docs

- [Implementation plan & roadmap](docs/IMPLEMENTATION_PLAN.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Authentication](docs/AUTHENTICATION.md)
- [Connections](docs/CONNECTIONS.md)
- [Security model](docs/SECURITY_MODEL.md)
- [MCP host compatibility](docs/MCP_COMPATIBILITY.md)

## License

Copyright © 2026 Md Mostafijur Rahman. All rights reserved (`UNLICENSED`). See [LICENSE](LICENSE).

---

<div align="center">

### Author

**Md Mostafijur Rahman (Mostafij Emon)**<br>
Lead Website Designer &amp; full-stack developer · Dhaka, Bangladesh

[![Portfolio](https://img.shields.io/badge/Portfolio-mostafijemon.com-0D152C?style=flat-square)](https://mostafijemon.com)
[![GitHub](https://img.shields.io/badge/GitHub-Mostafijemon24-181717?style=flat-square&logo=github)](https://github.com/Mostafijemon24)
[![Email](https://img.shields.io/badge/Email-hello%40mostafijemon.com-EA4335?style=flat-square&logo=gmail&logoColor=white)](mailto:hello@mostafijemon.com)

If this project is useful to you, please give it a ⭐. It helps other people find it.

</div>
