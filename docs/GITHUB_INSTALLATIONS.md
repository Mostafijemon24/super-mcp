# GitHub Installations, Accounts & Organizations

## Accounts (`github.accounts.list`)

Returns the normalized account(s) reachable through the tenant's GitHub
connection(s). Each entry is secret-free:

```jsonc
{
  "id": 123,
  "login": "acme",
  "type": "Organization",          // or "User"
  "installationId": 777,
  "repositorySelection": "selected", // or "all"
  "permissions": { "contents": "read", "pull_requests": "write", ... }
}
```

The `permissions` are the **installation permissions** granted on GitHub's side —
they feed the two-layer authorization model (see [`GITHUB_POLICY.md`](./GITHUB_POLICY.md))
and are mapped to capability scopes stored on `connection.scopes`.

## Organizations (`github.organizations.list`)

Lists only the organizations accessible *through the connection*. The account's
`accountType === "Organization"` entries are surfaced as organizations.

**Ambiguity is never resolved silently (§13, §50).** When a tenant has multiple
GitHub connections and no deterministic rule selects one, the service returns
`REQUIRES_INPUT` rather than guessing a connection. A caller disambiguates by
passing `connectionId`.

## Installation resolution (§11)

A repository is valid only if it belongs to the **correct installation**. The
resolution chain for any protected operation is:

```
Super MCP org
  → authorized Connection (tenant-bound)
    → Installation (installationId on the connection account)
      → Account (login)
        → Repository (must be in the installation's accessible set, owner === login)
```

The installation's accessible repositories are discovered via
`GET /installation/repositories` and persisted on `connection.account` (JSONB).
Repository resolution matches only against that set — a repo outside it returns
`NOT_FOUND` **without** calling GitHub (no enumeration leak).

## No database migration

The account context (`login`, `accountType`, `installationId`,
`repositorySelection`, discovered `repositories`, capability `scopes`) is stored in
the existing `connection.account` JSONB column. There is **no new table or
migration** — this follows the existing Connection schema (§48, §49). Secrets stay
in the vault, never in JSONB.
