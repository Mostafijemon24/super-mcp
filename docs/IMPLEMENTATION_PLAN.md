# Implementation Plan & Roadmap

Super MCP is built in phases. **A phase is complete only when it is implemented,
tested, verified at runtime, secured, and documented** (spec §222). This document
tracks the exact order from spec §221 and what has actually shipped.

## Phase completion rule

Writing code is **not** completion. Every phase must pass:
`lint → typecheck → unit → integration → MCP contract → security → build →
runtime smoke`.

## Delivered so far

### Phase 1 — Core infrastructure ✅
- `@super-mcp/core`: `Result<T,E>`, `AppError` hierarchy with HTTP mapping,
  canonical status enums (`ConnectionStatus`, `TaskStatus`, `ProviderStatus`,
  `PolicyDecision`, `ToolRisk`), env loader, structured logger with redaction hook.
- Monorepo: pnpm workspaces, shared strict `tsconfig`, ESLint flat config
  (bans `any`, empty catches, unused vars), Vitest, `docker-compose.yml`.

### Phase 2 — Authentication ✅
- `@super-mcp/auth`: PKCE S256 (`createPkcePair` / `verifyPkce`), OAuth 2.1
  Protected Resource Metadata (RFC 9728) + Authorization Server Metadata
  (RFC 8414) builders, `WWW-Authenticate` challenge builder, `TokenVerifier`
  (resource-server JWT validation of issuer/audience/expiry/scopes via JWKS).
- `@super-mcp/security`: envelope encryption (AES-256-GCM, KEK-wraps-DEK),
  `CredentialVault` with tenant-bound AAD, deep secret redaction.

### Phase 3 — One-click connection system ✅
- `@super-mcp/connections`: `ConnectionProvider` abstraction,
  `OAuthConnectionProvider` base (authorization-code + PKCE, refresh w/ rotation,
  revocation), `ConnectionManager` (begin/complete/test/refresh/disconnect,
  multi-account, encrypted token storage, replay-protected state).

### Phase 4 — MCP Gateway ✅
- `@super-mcp/mcp-gateway`: Streamable HTTP MCP endpoint, discovery documents,
  auth middleware emitting discovery-capable 401 challenges, `system.version`,
  `system.selfTest`, `system.whoami`.

### Phase 5 — MCP Client (foundation) ◑ partial
- The gateway consumes the official MCP SDK; a dedicated External MCP **client**
  package for federation (§75–77) is scheduled next.

### Phase 6 — Database-level tenant isolation ✅
- `@super-mcp/database`: `pg`-based layer (ORM-free, deliberate — see
  [DATABASE.md](DATABASE.md)), transaction-local tenant GUCs, SQL migration runner,
  repositories, membership-gated `TenantContext` resolver, admin bootstrap, seed.
- **PostgreSQL RLS** on all tenant tables + identity policies; app role (RLS
  enforced) vs owner role (migrations/seed). Audit logs append-only for the app role.
- 9 integration tests vs **real Postgres**: cross-tenant, IDOR, enumeration,
  `WITH CHECK`, worker-by-id, audit isolation, org switching.

### Phase 7 — Dynamic Tool Registry ✅
- `@super-mcp/authorization`: roles + granular permissions + `AuthorizationService`.
- `@super-mcp/registry`: `ToolRegistry` (versioning, search, capability discovery,
  permission-based hiding), `ProviderRegistry`, `PolicyEngine`, and the
  `ToolExecutor` pipeline (authn→tenant→authz→validate→policy→connection→scope→
  provider→approval→execute→verify→audit). See [TOOLS.md](TOOLS.md).
- Gateway rewired: dynamic `tools/list` from the registry (permission-filtered),
  `tools/call` exclusively through the executor, membership→role principal resolver.
- 23 tests (authorization 6 + registry 17) + gateway contract/security tests.

## Remaining phases (not yet built)

| Phase | Scope | Notes |
| --- | --- | --- |
| 5 | External MCP client / federation | discover, listTools, callTool, trust policy |
| 8 | WordPress connector pairing | lightweight bridge, pairing tokens (next vertical slice) |
| 9 | Task engine | BullMQ, states, idempotency, retries, checkpoints (§108–112, §176) |
| 10 | Verification engine | real external-state checks (§55–56) |
| 11 | Connector protocol | pairing tokens, heartbeat, revocation (§78–85) |
| 12 | WordPress connector | lightweight bridge plugin (§81–82) |
| 13–22 | Website/Security/Design/SEO/Ads/Meta/Media/Browser/Cloud MCP | per-domain tools |
| 23 | External MCP federation | combine Super MCP + external servers |
| 24 | Premium / entitlements | `EntitlementService`, `FeatureFlagService`, `UsageMeter`, `BillingProvider` |
| 25 | Admin dashboard | Next.js connection center, consent UI, security center |
| 26 | Marketplace architecture | provider/connector/tool marketplaces |
| 27–28 | Agent orchestration + autonomous workflows | MasterAgent, DAG workflow engine |
| 29–30 | Final security + production audit | full gates |

## External credential boundary (§223–225)

Where a real external credential or API is required (Google Ads, Meta, Higgsfield,
a hosted IdP, etc.) the platform **does not fabricate it**. It implements
everything else and surfaces `EXTERNAL_CREDENTIAL_REQUIRED` /
`CAPABILITY_NOT_SUPPORTED` with exact configuration instructions.

## Deterministic quality gate

The ultimate authority on "done" is **not** the agent's self-assessment but a
deterministic CI gate: `TypeScript + Lint + Unit + Integration + MCP Contract +
Security + E2E + Runtime + External-State Verification`. The GitHub Actions
pipeline implementing this lands with Phase 6.
