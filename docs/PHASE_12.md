# Phase 12 — GitHub & Developer Operations Provider

## Status

Implemented. New package `@super-mcp/github` + gateway wiring + docs, on the one
universal pipeline. Full monorepo gate green (see the final report in chat).

## What was built

- **`@super-mcp/github`** — a native Super MCP provider:
  - `api-version.ts` — centralized, validated, configurable GitHub API version.
  - `jwt.ts` — RS256 App JWT via `node:crypto` (no external JWT dependency).
  - `provider.ts` — `GitHubAppProvider` implements `ConnectionProvider` directly,
    reusing `ConnectionManager` / `CredentialVault` / `PendingAuthorizationStore`.
  - `client.ts` — `GitHubApiClient`: typed methods only, SSRF-locked to
    `api.github.com`, bounded pagination, version/accept/user-agent headers.
  - `errors.ts` — GitHub → `AppError` mapping + rate-limit parsing.
  - `resolvers.ts`, `permission-mapper.ts`, `paths.ts` — repo resolution, installation
    permission → capability scope mapping, path-traversal/sensitive-path handling.
  - `service.ts` — orchestration: tenant/installation isolation, two-layer authz,
    read-after-write verification, conflict detection.
  - `tools.ts` — 25 typed tools + `mutation.verify`.
- **Authorization** — 20 `github.*` permissions + role mappings (VIEWER read-only).
- **Gateway** — `apps/mcp-gateway/src/github.ts` composition root + connection
  endpoints (`begin` / `callback` / list / disconnect) + wiring in `server.ts`.
- **Docs** — `GITHUB*.md` (this set), with ADR decisions folded in (§56).

## Architecture decisions (ADRs, §56)

1. **GitHub App installation is the preferred connection mechanism** (not PAT-first).
2. **No arbitrary GitHub API** — typed methods + explicit tools only.
3. **Repository / installation-level authorization** — tenant-bound resolution; no
   enumeration leak.
4. **Read-after-write verification** — HTTP 2xx is never proof.
5. **High-risk ops require approval** — PR merge, Actions rerun, file update
   (sensitive paths). Approval is bound to the exact operation (incl. head SHA).

(No `docs/adr/` directory exists in this repo, so ADRs are documented here and in
[`GITHUB_AUTH.md`](./GITHUB_AUTH.md), consistent with prior phases.)

## Verified API assumptions

See [`GITHUB_AUTH.md`](./GITHUB_AUTH.md). Default API version `2026-03-10`;
`2022-11-28` also supported; host `api.github.com`; App JWT (RS256) → installation
token (~1h); pagination via `Link`; rate-limit headers parsed.

## Tenant & installation isolation

See [`GITHUB_SECURITY.md`](./GITHUB_SECURITY.md). Cross-tenant and
outside-the-installation references return `NOT_FOUND` without calling GitHub.

## Testing

- `@super-mcp/github`: 64 tests (unit + contract + e2e/security) — green.
- Gateway: 40 tests (incl. 4 GitHub endpoint tests) — green.
- Full existing baseline preserved.

## Runtime smoke

With no live GitHub credentials configured, the server logs **"LIVE GITHUB
CREDENTIALS NOT CONFIGURED — GitHub vertical NOT enabled"** and the vertical is not
mounted (no fabricated calls). With `DATABASE_URL`, `MASTER_ENCRYPTION_KEY`,
`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_SLUG` set, the vertical enables
and registers its tools/provider/endpoints.

## Non-goals & next phase

See [`GITHUB_LIMITATIONS.md`](./GITHUB_LIMITATIONS.md). Recommended next: **Phase 13 —
Cloud & DevOps Provider Foundation** (deployment orchestration), building on this
provider without cloud logic leaking into it.
