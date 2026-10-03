# Architecture

Super MCP is **server-first, MCP-first, security-first, verification-first,
provider-neutral, host-neutral, multi-tenant** (spec §220). The MCP runtime runs
in the cloud over HTTPS — **not** inside WordPress, a browser extension, or the
user's machine (§4).

## High-level flow

```
AI Host ─ one-click OAuth 2.1/PKCE ─▶ Super MCP (Streamable HTTP)
                                         │
                              Auth / Policy  +  Tenant context
                                         │
                                   Master Agent            (planned)
                                         │
                                 Orchestration Engine      (planned)
        ┌──────────┬──────────┬──────────┼──────────┬──────────┐
     Website    Security     SEO        Ads       Media     External MCP
       MCP        MCP        MCP        MCP        MCP        (federation)
        │                                                     (planned)
   Lightweight Connector ─▶ User Website
```

Only the **connection + gateway spine** (bold path to the gateway) and the
security/auth foundations exist today; everything below the gateway is on the
roadmap.

## Layering & dependency rule

Dependencies point **inward**. Provider-specific logic must never leak into the
core or orchestration layers (spec §12, RULE 12).

```
core  ◀─ security ◀─ auth ◀─ connections ◀─ mcp-gateway
             ▲          ▲         ▲
             └──────────┴─────────┘  (all leaf packages depend only on core)
```

- **`@super-mcp/core`** — zero runtime deps. Shared primitives only.
- **`@super-mcp/security`** — crypto + redaction; depends on core.
- **`@super-mcp/auth`** — OAuth/PKCE/JWT; depends on core (+ jose).
- **`@super-mcp/connections`** — provider abstraction + manager; depends on
  core, auth, security.
- **`@super-mcp/mcp-gateway`** — transport + HTTP + MCP tools; wires the above.

## Transport (§48)

- **Primary (production):** Streamable HTTP, stateless per request → horizontally
  scalable, no global in-memory session state (§184).
- **Development:** stdio (planned local dev harness).
- **Protocol version:** tracks the installed `@modelcontextprotocol/sdk`
  (currently 1.32.x) rather than hard-coding an obsolete version (§49).

## Statelessness & scale

Each `/mcp` POST constructs a fresh `McpServer` + `StreamableHTTPServerTransport`
bound to the request's verified claims, then tears them down on response close.
Durable state lives in Postgres; ephemeral state (queues, locks, rate limits,
pairing/state tokens) lives in Redis (§185–186). Object artifacts go to
S3-compatible storage (§187).

## Recommended stack (spec §63)

Next.js · Node.js · TypeScript (strict) · PostgreSQL · Redis · BullMQ · Docker ·
S3-compatible storage.

## Error → transport mapping

Domain code throws typed `AppError`s carrying a stable `code`, HTTP `status`, and
optional `requiredScopes`. Transports translate these into the correct protocol
response (e.g. a `SCOPE_REQUIRED` error becomes a 403 + `WWW-Authenticate` with
an `insufficient_scope` + `scope=` hint, enabling progressive consent, §41–42).
