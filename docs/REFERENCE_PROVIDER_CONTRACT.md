# Reference Provider Contract (Golden)

Status: **FROZEN** as of Phase 8.5. The WordPress vertical is the canonical
implementation. Every new provider (Google Ads, Meta Ads, SEO, GitHub, Cloud,
Media, …) MUST follow this contract. When a developer asks *"how do I build the
X provider?"*, the answer is: **implement this contract, using WordPress as the
worked example.**

## The pipeline (non-negotiable order)

```
Provider → Connection → Registry → Authorization → Policy → Approval → Execute → Verify → Audit
```

This order is enforced by the `ToolExecutor` (`packages/registry/src/executor.ts`).
No code path may invoke a tool handler outside this pipeline.

| Stage | Enforced by | Rule |
| --- | --- | --- |
| Provider | `ProviderRegistry` | tool runs only if its provider is usable |
| Connection | `ConnectionChecker` + handler | a usable connection must exist; handler resolves the exact one (no silent guessing) |
| Registry | `ToolRegistry` | tools are discovered dynamically, never hard-coded; hidden if unauthorized |
| Authorization | `AuthorizationService` | principal must hold the tool's internal permissions |
| Policy | `PolicyEngine` | org allow/deny (deny-wins) + risk/approval gating |
| Approval | executor | HIGH/CRITICAL or `requiresApproval` → `APPROVAL_REQUIRED` until approved |
| Execute | handler | real provider operation via official API/connector; never faked |
| Verify | `verify` hook | **independent** re-read of external state; HTTP 200 is not proof |
| Audit | `Auditor` | every execution recorded to the append-only log |

## Two connection shapes

Make the connection model explicit — providers fall into one of two shapes:

**A. Connector-based** (a component runs inside the target system)
```
Super MCP → Connector (HMAC, allowlisted ops) → System
```
Example: **WordPress**. Requires the frozen
[Connector Protocol](./CONNECTOR_PROTOCOL.md): pairing, signing, nonce/timestamp,
capabilities, heartbeat, version compatibility.

**B. API-based** (the provider exposes a remote API; no in-system component)
```
Super MCP → OAuth Connection → Provider API
```
Example: **Google Ads** (Phase 9). Uses the existing OAuth 2.1 + PKCE connection
subsystem (`@super-mcp/connections`) instead of a connector; there is **no**
website-side connector and **no** HMAC wire protocol — the durable credential is
an OAuth token set in the vault. Everything else in the pipeline is identical.

> Keep this distinction crisp in code: connector-based providers depend on
> `@super-mcp/connector-protocol`; API-based providers depend on
> `@super-mcp/connections` (OAuth) and the provider SDK/REST client.

## Required building blocks (per provider)

| Building block | WordPress reference | Notes for a new provider |
| --- | --- | --- |
| Provider definition | `wordpress/src/provider.ts` | id, capabilities, required credentials |
| Connection model | existing `connections` table + account JSONB | reuse; do not create a parallel store |
| Credentials | `CredentialVault` + `PgVaultStore` | envelope-encrypted, tenant-AAD-bound; never log/echo |
| Scopes (external) | `wordpress/src/scopes.ts` (`wp.*`) | least-privilege; negotiated per connection |
| Permissions (internal) | `authorization` (`wordpress.*`) | added to the single role matrix |
| Tools + metadata | `wordpress/src/tools.ts` | risk level, permissions, scopes, `requiresConnection`, `requiresApproval`, `supportsVerification` |
| Diagnosis/logic | `wordpress/src/service.ts`, `diagnosis.ts` | all intelligence server-side |
| Verification | `verify` hooks | independent read-after-write |
| Wiring | `apps/mcp-gateway/src/wordpress.ts` | provider+tools+DB-backed `ConnectionChecker`+`Auditor` |
| Tests | `wordpress/src/*.test.ts` | security + e2e + verification-failure + tenant isolation |
| Docs | `docs/WORDPRESS_*` | connector/protocol/security/operations |

## New-provider checklist

1. **Provider**: add a `ProviderDefinition`; register in a composition root.
2. **Connection**: choose shape A (connector) or B (OAuth API). Reuse the
   `connections` entity + `CredentialVault`. Never store raw tokens.
3. **Scopes & permissions**: define external scopes (least-privilege) and add
   internal permissions to the role matrix.
4. **Tools**: define code-backed `ToolDefinition`s with honest metadata. Isolate
   mutations into HIGH-risk, `requiresApproval`, verifiable tools.
5. **Resolve explicitly**: never silently pick an account/target —
   ambiguity → `REQUIRES_INPUT`, absence → `CONNECTION_REQUIRED`.
6. **Execute via official API** (shape B) or allowlisted connector ops (shape A).
   No arbitrary execution, no generic `fetch(url)` (SSRF guard required for any
   outbound URL).
7. **Verify independently**: re-read provider state after every mutation; fail
   `VERIFICATION_FAILED` if the end-state isn't achieved.
8. **Audit**: ensure the executor's `Auditor` is wired (DB-backed).
9. **Tests**: cover auth, tenant isolation (IDOR → `NOT_FOUND`), approval gate,
   independent-verification-catches-lie, and provider-specific safeguards.
10. **Docs**: mirror the WordPress docs set.

## Invariants every provider inherits

- Server-side MCP; the MCP server is a **resource server** (validates tokens,
  never issues them).
- Tenant isolation via Postgres RLS; cross-tenant access is impossible.
- Secrets live only in the envelope vault; deep redaction in logs.
- Never fake an external operation; never claim success without verification.
- Deterministic, typed errors (connection/scope/approval/capability/version).
