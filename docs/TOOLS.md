# Tool Registry, Providers & Executor (Phase 7)

The agent/gateway **never hard-codes tools** (§30, §72). It queries a dynamic
registry; MCP `tools/list` is generated from it (§62) and `tools/call` flows
exclusively through the `ToolExecutor` (§50).

## ToolDefinition (§31)

A tool is **code-backed metadata**: the DB may govern availability/policy (§74–75)
but never supplies executable code (RULE: no arbitrary dynamic code execution).

Key fields: `id`, `name`, `version`, `description`, `category` (§32), `providerId`,
`inputSchema` (zod), `outputSchema?`, `riskLevel` (READ/LOW/MEDIUM/HIGH/CRITICAL,
§40), `permissions` (internal, §41), `scopes` (external provider OAuth scopes,
§42), `requiresConnection` (§64), `requiresApproval`, `isIdempotent`,
`supportsRollback`, `supportsVerification`, `timeoutMs`, `retryPolicy`, `status`
(§33), `handler`, `verify?`, `rollback?`.

## ToolRegistry (§34–38, §56–57)

- `registerTool` validates id/name/version/description/handler.
- `get(id, version?)` resolves the latest non-revoked version (versioning, §56).
- `list` / `visibleDefinitions` filter by category/provider/risk/status and
  **hide tools the principal lacks permission for** (§63).
- `searchTools` / `discoverCapabilities` support capability discovery (§37–38)
  without dumping the whole catalog into AI context (§39).
- Deprecated tools stay discoverable only with `includeDeprecated` and are flagged
  (§57); disabled/revoked tools are hidden.

## ProviderRegistry (§51–55)

`register / get / list / enable / disable / health / providersFor`. Health states
come from `ProviderStatus` (HEALTHY/DEGRADED/AUTH_REQUIRED/RATE_LIMITED/
UNAVAILABLE/DISABLED). Routing can pick among providers for a capability
(healthy first), but explicit user selection always wins (§55).

## ToolExecutor pipeline (§47–49)

Every call runs this ordered pipeline; failure at any step stops execution and is
audited:

```
RESOLVE → STATUS → AUTHORIZE(permissions) → VALIDATE INPUT → POLICY(org allow/deny)
  → CONNECTION → SCOPE → PROVIDER health → APPROVAL → EXECUTE(timeout)
  → VALIDATE OUTPUT → VERIFY → AUDIT → RETURN
```

Typed failures (mapped to MCP tool errors / HTTP status):

| Condition | Error code | Status |
| --- | --- | --- |
| unknown / disabled tool | `CAPABILITY_NOT_SUPPORTED` | 400 |
| revoked tool, policy deny, missing permission | `UNAUTHORIZED` | 403 |
| bad input | `VALIDATION` | 422 |
| provider not connected (§65) | `CONNECTION_REQUIRED` | 428 |
| connected but missing scope (§66) | `SCOPE_REQUIRED` | 403 |
| provider unavailable (§68) | `PROVIDER_UNAVAILABLE` | 502 |
| needs approval (§43–44) | `APPROVAL_REQUIRED` | 428 |
| output/verify failure | `VERIFICATION_FAILED` | 500 |

Dependencies are injectable (DB-agnostic): `ConnectionChecker` (§64),
`OrgPolicyProvider` (§58–60), `PolicyEngine` (§214–215), `Auditor` (§69),
`MetricsSink` (§70). Auditing never crashes execution.

## PolicyEngine (§214–215)

`DefaultPolicyEngine` returns `ALLOW / DENY / REQUIRE_APPROVAL`:
deny-list wins over allow-list (§60); HIGH/CRITICAL risk or `requiresApproval`
forces approval unless the context carries an approval grant.

## Gateway wiring

`createSystemRegistry(config)` registers `system.version`, `system.selfTest`,
`system.whoami` as ToolDefinitions. On each authenticated `/mcp` request the
gateway resolves a trusted `Principal` (membership → role), then builds a
stateless MCP server exposing only the principal's visible tools, each routed
through the executor.

## Verification

`packages/registry/src/registry.test.ts` (17 tests) covers registration,
versioning, permission hiding, search/discovery, provider health, and the full
executor matrix (§71–73): success, unknown tool, invalid input, permission denied,
connection required, scope required, provider unavailable, approval gate, org
deny-list, verification failure, and success/failure auditing.
`apps/mcp-gateway/src/mcp-server.test.ts` verifies dynamic `tools/list`,
permission-based hiding, and executor-routed `tools/call` over a real in-memory
MCP client/server pair.
