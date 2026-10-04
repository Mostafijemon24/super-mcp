# GitHub Tool Catalog

All tools run through the one universal `ToolExecutor` pipeline. `tools/list` only
shows tools the principal is authorized for. Every tool id uses dotted segments
(hyphens allowed, e.g. `github.pull-requests.list`).

## Reads (risk: READ)

| Tool | Purpose |
| --- | --- |
| `github.connection.test` | Validate the connection + installation token (health check). |
| `github.accounts.list` | Normalized accounts (no secrets). |
| `github.organizations.list` | Organizations reachable through the connection. |
| `github.repositories.list` | Accessible repositories (filterable). |
| `github.repository.get` | Canonical repository identity. |
| `github.branches.list` | Branches of a repository. |
| `github.commits.list` | Commits of a repository/branch. |
| `github.issues.list` | Issues (pull requests excluded). |
| `github.issue.get` | One issue. |
| `github.pull-requests.list` | Pull requests. |
| `github.pull-request.get` | One pull request (incl. `headSha`, `merged`). |
| `github.checks.list` | Check runs for a ref. |
| `github.actions.runs.list` | Workflow runs. |
| `github.actions.run.get` | One workflow run. |
| `github.deployments.list` | Deployments (**read-only**, no triggering). |
| `github.releases.list` | Releases (**read-only**). |
| `github.file.read` | File contents (path-traversal rejected, size-limited, no silent truncation). |

## Mutations

| Tool | Risk | Approval | Idempotent | Notes |
| --- | --- | --- | --- | --- |
| `github.issue.create` | MEDIUM | no | no | Verified: create → read → compare title. |
| `github.issue.update` | MEDIUM | no | yes | Read-before / read-after. |
| `github.pull-request.create` | MEDIUM | no | no | Validates head/base branches; verified. |
| `github.pull-request.update` | MEDIUM | no | yes | Read-before / read-after. |
| `github.pull-request.merge` | HIGH | **yes** | no | `expectedHeadSha` binding; verified `merged===true`. |
| `github.actions.run.rerun` | HIGH | **yes** | no | Returns `PENDING_VERIFICATION`. |
| `github.file.update` | MEDIUM/HIGH | HIGH→**yes** | no | `expectedSha` required (no blind overwrite → `CONFLICT`); sensitive paths → HIGH. |

## Verification tool

- `github.mutation.verify` — re-resolves the target and re-reads live state to
  independently confirm a prior mutation (merge → `verifyPullRequestMerged`;
  file.update → re-read sha; rerun → run active / attempt advanced, **not**
  "success"). See [`GITHUB_VERIFICATION.md`](./GITHUB_VERIFICATION.md).

## Not provided (non-goals, §57)

No arbitrary REST/GraphQL, no raw git, no cloning, no code execution, no secret
retrieval/rotation, no branch-protection modification, no branch/repo deletion, no
org/team/collaborator/billing admin, no production deployment triggering, no
Marketplace/Copilot/Enterprise/Advanced-Security admin. See
[`GITHUB_LIMITATIONS.md`](./GITHUB_LIMITATIONS.md).
