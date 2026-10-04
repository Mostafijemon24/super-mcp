# GitHub Authentication & Verified API Assumptions

## Verified GitHub API facts (inspected October 2026)

These were verified against the current official GitHub REST documentation at
implementation time. They are centralized in code (`src/api-version.ts`) so they
are never scattered or silently stale.

| Fact | Value |
| --- | --- |
| API host | `https://api.github.com` |
| Accept header | `application/vnd.github+json` |
| Version header | `X-GitHub-Api-Version` |
| Default API version used | `2026-03-10` (current GA, no announced EOS) |
| Also supported | `2022-11-28` (supported through 2028-03-10; implicit default) |
| App auth | RS256 JWT signed with the App private key |
| JWT claims | `iss` = App id, `iat` backdated 60s, `exp` ≤ 10 minutes |
| Installation token endpoint | `POST /app/installations/{installation_id}/access_tokens` (Bearer = App JWT) |
| Installation token | `ghs_...`, expires in ~1 hour |
| Installation metadata | `GET /app/installations/{installation_id}` (account, permissions, repository_selection) |
| Accessible repos | `GET /installation/repositories` |
| Pagination | `Link` header `rel="next"`; `per_page` max `100` |
| Rate-limit headers | `x-ratelimit-limit` / `-remaining` / `-reset`, `retry-after` |
| Error body | `{ message, documentation_url, errors? }` |

The API version is configurable **only** through the approved config path
(`GITHUB_API_VERSION` env / `GitHubApiClient({ apiVersion })`), validated against
`SUPPORTED_API_VERSIONS` and a `YYYY-MM-DD` shape. Unknown/invalid versions are
rejected (`resolveApiVersion`).

## Authentication flow (GitHub App installation)

1. **Install the App.** `github/connections/begin` returns the App installation URL
   `https://github.com/apps/{slug}/installations/new?state=<single-use-state>`.
2. **Callback.** GitHub redirects to `/connections/github/callback` with
   `installation_id` + `state` (note: an installation callback carries
   `installation_id`, **not** an OAuth `code`). The single-use `state` binds the
   installation to the pending request.
3. **Mint token.** The provider signs an App JWT (RS256, via `node:crypto` — no
   external JWT dependency) and calls the installation-token endpoint. The 1-hour
   installation token is stored encrypted in the `CredentialVault` (never in
   connection metadata).
4. **Discover account.** `GET /app/installations/{id}` populates the normalized
   account (`login`, `accountType`, `installationId`, `repositorySelection`,
   installation `permissions` → capability scopes).
5. **Refresh.** Installation tokens are short-lived. The embedded `installationId`
   lets `ConnectionManager.getAccessToken` re-mint a fresh token on demand
   (there is no OAuth refresh token for App installations).

## Why not OAuth-base / not PAT-first (ADRs)

### ADR 12-1 — GitHub App installation is the preferred connection mechanism
PATs are long-lived, broadly scoped, and user-bound. GitHub App installations are
org-scoped, least-privilege (per-resource permissions), short-lived, and
revocable centrally. Super MCP therefore treats App installation as the primary
(and only shipped) connection mechanism. **PATs are not a primary mechanism (§5).**

### ADR 12-2 — No arbitrary GitHub API
There is no generic request/fetch/GraphQL/raw tool. The API client exposes only
typed methods; every operation is an explicit typed tool. This keeps the
authorization/policy/verification surface finite and auditable (§7, §8).

### Why implement `ConnectionProvider` directly (not extend the OAuth base)
GitHub App installation is **not** OAuth authorization-code. `GitHubAppProvider`
implements the `ConnectionProvider` interface directly but still reuses
`ConnectionManager`, `CredentialVault`, and the `PendingAuthorizationStore` — so
there is exactly one connection subsystem (§4). `installation_id` is passed as the
`code` to `exchangeCode`, and embedded in the token set so refresh can re-mint.

## Secrets handling

- The App **private key**, **App id**, and **slug** are *provider configuration*,
  not tenant credentials. The private key is never logged and never returned to
  the AI host.
- Installation tokens are vault-only (`connection:${id}` ref), never returned to
  the host, never written to audit. `redact()` scrubs `ghs_`/`ghp_`/Bearer/JWT.
