# GitHub Repository Resolution

## Reference forms (§14)

A repository can be referenced three ways; all normalize to the same canonical
identity before any operation:

| Form | Example |
| --- | --- |
| `owner/repo` | `acme/widgets` |
| bare name | `widgets` (resolved if unambiguous within the installation) |
| numeric id | `123456` |
| GitHub URL | `https://github.com/acme/widgets` |

URLs are parsed for `owner/name` only. **A URL is never treated as an arbitrary
HTTP target** — `GitHubApiClient` is SSRF-locked to `api.github.com`, and a URL on
any non-`github.com` host is rejected (`parseRepoReference`).

## Canonical identity

```jsonc
{
  "id": 123456,
  "nodeId": "R_abc",
  "owner": "acme",
  "name": "widgets",
  "fullName": "acme/widgets",
  "defaultBranch": "main",
  "private": true,
  "installationId": 777
}
```

## Resolution rules

`GitHubRepositoryResolver.resolveTarget(accessibleRepos, ref)`:

- **id / `owner/repo`** → exact match within the accessible set, else `NOT_FOUND`.
- **bare name** → unique match within the set; if multiple owners expose the same
  name, `REQUIRES_INPUT` (never pick the first).
- Any reference **outside** the installation's accessible set → `NOT_FOUND`
  (non-enumerating; GitHub is not called).

Installation isolation (§11) is additionally enforced in the service: the resolved
repository's `owner` must equal the connection account's `login`.

## Reads

- `github.repositories.list` — the accessible set, with optional client-side
  filters (visibility, archived, name substring).
- `github.repository.get` — canonical identity for one repository.
- `github.branches.list`, `github.commits.list` — scoped to a resolved repository.
