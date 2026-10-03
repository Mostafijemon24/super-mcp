# Security Model

Security is a first-class design constraint (spec §200–204, §231). This document
describes what is enforced today and what is scheduled.

## Non-negotiable rules (spec §231) — status

| Rule | Enforced now? | How |
| --- | --- | --- |
| 2 — Never expose secrets | ✅ | envelope encryption + deep redaction in logger |
| 3 — Never bypass authentication | ✅ | gateway rejects tokenless/invalid `/mcp` with 401 |
| 4 — Never bypass authorization | ◑ | `TokenVerifier` + `requireScopes`; full PolicyEngine planned |
| 8 — Never allow cross-tenant access | ✅ | AAD-bound vault + tenant-scoped stores + tests |
| 12 — No provider logic in core | ✅ | `ConnectionProvider` abstraction |
| 15 — No manual token copying | ✅ | OAuth 2.1 + PKCE + discovery |
| 1,5,6,7,9,10,11,16–20 | ⏳ | land with task/verification/provider phases |

## Credential protection (§35, §69–70)

- **Envelope encryption** (`EnvelopeCipher`): AES-256-GCM. A random Data
  Encryption Key (DEK) encrypts each secret; the master Key Encryption Key (KEK)
  wraps the DEK. Enables KEK rotation and limits blast radius.
- **AAD binding**: every envelope is authenticated against
  `organizationId:ref`, preventing cross-tenant replay of ciphertext.
- **Tamper detection**: GCM auth tags; any mutation fails decryption (tested).
- **`CredentialVault`**: stores only envelopes; `reveal` is tenant-checked.
- **Redaction** (`createRedactor`): deep-redacts sensitive keys
  (password/token/secret/authorization/cookie/…) and credential-shaped values
  (Bearer, JWT, `sk-`/`gh*_` tokens) before anything is logged.
- **Constant-time comparison** (`safeEqual`) for secrets/signatures.

## Transport & authN (§20, §125)

- HTTPS in production; bearer-token resource-server validation.
- Standards-compliant 401 `WWW-Authenticate` discovery challenges.
- OAuth 2.1 (no implicit grant), PKCE S256, `state` CSRF token, single-use
  authorization state (replay protection).

## Tenant isolation (§66, §126)

Current in-memory stores are tenant-scoped and covered by explicit "Tenant A
cannot read Tenant B" tests. Database-level isolation (`organization_id` on every
row + constraint tests across websites/credentials/tasks/artifacts/logs/
connections) lands in Phase 6.

## Planned hardening (not yet implemented)

- **PolicyEngine** (§214–215): `ALLOW / DENY / REQUIRE_APPROVAL / REQUIRE_REAUTH /
  REQUIRE_SCOPE` decisions over user/org/role/tool/provider/risk/plan.
- **SSRF protection** (§122): protocol/host/DNS/private-IP/redirect validation on
  all server-side fetches.
- **Prompt-injection defense** (§121): treat all external content as untrusted
  data that can never override system instructions.
- **File security** (§123), **emergency kill switch / incident mode** (§164–168),
  **audit log** (§39, §115), **dependency/secret/SAST/container scans** (§190).

## Reporting

No production secrets live in the repo. `.env` is git-ignored; `.env.example`
documents required configuration with placeholder values only.
