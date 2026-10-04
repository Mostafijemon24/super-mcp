# GitHub Provider — Limitations & Non-Goals

## Non-goals (§57) — explicitly NOT implemented

- Arbitrary REST or GraphQL access; a generic request/fetch/raw tool.
- Raw git operations, cloning, or code execution.
- Secret **retrieval** or rotation (no tool returns secret values).
- Branch-protection modification.
- Branch or repository **deletion**.
- Organization / team / collaborator / billing administration.
- Production **deployment triggering** (deployments are read-only).
- GitHub Marketplace, Copilot, Enterprise, or Advanced Security administration.

## Known limitations

- **PAT connections are not shipped.** Only GitHub App installation auth is
  supported (by design, §5).
- **Installation tokens are short-lived** (~1 hour) and re-minted on demand; there is
  no OAuth refresh token for App installations.
- **Deployments / releases are read-only.**
- **Workflow rerun** returns `PENDING_VERIFICATION`; success must be polled later.
- **Pagination is bounded** (default `maxPages=10`, `maxItems=500`, `perPage=100`) to
  avoid unbounded traversal — very large result sets are truncated at the bound.
- **No database migration** was introduced; account context lives in the existing
  `connection.account` JSONB.

## Rate limiting (§42–§45)

Rate-limit headers (`limit`/`remaining`/`reset`/`retry-after`) are parsed and
surfaced. A `403` is disambiguated into `RATE_LIMITED` vs `FORBIDDEN` using
`remaining === 0` / `retry-after` / message. The client does not hammer GitHub after
being rate-limited, and never blindly retries non-idempotent mutations (merge, rerun,
file update, create).

## Deferred to later phases

Cloud/DevOps orchestration (deployment triggering, environments) is deferred to
Phase 13. The GitHub provider contains **no cloud logic** and is designed so Phase 13
can build on it without redesigning the core (§59).
