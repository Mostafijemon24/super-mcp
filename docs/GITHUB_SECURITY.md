# GitHub Security Model

## Tenant isolation (§10)

Every connection belongs to a Super MCP organization; every installation/repository
relationship is tenant-bound. The service **never** trusts an
`installationId` / `organizationId` / `repositoryId` / `owner` / `repo` supplied by
the AI host without resolving it against the tenant's authorized connection.

- A cross-tenant reference (Tenant A → Repository B) resolves to `NOT_FOUND`
  (non-enumerating) and **does not call GitHub**.
- `ConnectionManager.getConnection(id, orgId)` scopes every connection read to the
  org; another org's connection id is invisible.

## Installation isolation (§11)

A valid repository must also belong to the correct installation. Resolution walks
Org → Connection → Installation → Account → Repository; the resolved repo's `owner`
must equal the connection account `login`, and it must be in the installation's
accessible set.

## No enumeration leak (§51)

Repository resolution only matches against the installation's accessible set. A repo
outside the set (or belonging to another tenant/installation) returns `NOT_FOUND`
without revealing whether it exists — GitHub is never queried for it.

## SSRF lock

`GitHubApiClient` is locked to `api.github.com` via `assertSafeUrl({ allowHosts })`.
Repository URL references are parsed for `owner/name` only; a URL on any other host
is rejected. There is no tool that accepts an arbitrary URL as an HTTP target.

## Secrets (§34, §47)

- **Never** exposed: installation tokens, the App private key, the App client
  secret, and GitHub secret *values*. There is no `github.secret.get` returning
  contents (§34).
- Installation tokens live only in the `CredentialVault` (encrypted), never in
  connection metadata/JSONB, never returned to the AI host, never written to audit.
- `redact()` scrubs `ghs_`/`ghp_`/`gho_`/`ghu_`/`ghr_` tokens, `Bearer` headers,
  JWTs, and sensitive keys from logs and observability events. The e2e suite asserts
  the installation token never appears in any audit record (§47).

## Security test coverage (§51)

The e2e/security suite (`github.e2e.test.ts`) asserts:

- cross-tenant repo access → `NOT_FOUND`, no provider call;
- repo outside the accessible set → `NOT_FOUND` (no enumeration);
- org/repo ambiguity → `REQUIRES_INPUT` (never silent selection);
- multiple connections → `REQUIRES_INPUT`;
- missing Super MCP permission → authorization failure (VIEWER cannot mutate);
- missing GitHub permission → `SCOPE_REQUIRED` (no downgrade);
- missing approval → approval required (merge mutations = 0);
- invalid approval target (changed head SHA) → `CONFLICT`, no execute;
- a lying provider on merge → `VERIFICATION_FAILED`;
- file conflict (changed SHA) → `CONFLICT`;
- path traversal → `VALIDATION`;
- installation token never leaks into audit.
