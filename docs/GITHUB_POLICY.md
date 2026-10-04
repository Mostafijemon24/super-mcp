# GitHub Policy, Risk & Approval

All policy decisions go through the centralized `PolicyEngine` — risk is declared on
the tool definition, never duplicated inside tool handlers (§37).

## Risk model

| Operation | Risk |
| --- | --- |
| All reads | READ |
| `issue.create` / `issue.update` | MEDIUM |
| `pull-request.create` / `pull-request.update` | MEDIUM |
| `file.update` (ordinary path) | MEDIUM |
| `file.update` (sensitive path) | HIGH |
| `pull-request.merge` | HIGH |
| `actions.run.rerun` | HIGH |

HIGH-risk tools carry `requiresApproval: true`. The `DefaultPolicyEngine` requires
an approval when `requiresApproval || riskLevel ∈ {HIGH, CRITICAL}` and the context
has no approved approval. MEDIUM operations are verified but do **not** auto-require
approval.

## Two-layer authorization (§36)

Every mutation requires **both**:

1. **Super MCP permission** — the principal's role must hold the tool's `github.*`
   permission (e.g. `github.pull_requests.merge`). Missing → authorization failure
   (tool is hidden in `tools/list`).
2. **GitHub installation permission** — the connection's capability scopes (mapped
   from the App installation permissions) must cover the tool's `scopes`. Missing →
   `SCOPE_REQUIRED` **without** an unnecessary GitHub API call (the executor checks
   scope before provider execution; there is no silent downgrade).

## Sensitive paths (§33)

`file.update` classifies sensitive paths via the centralized matcher (not hard-coded
in the tool): `.github/workflows/*`, `Dockerfile`, `docker-compose*`, `terraform/*`,
`*.tf`/`*.tfvars`, `k8s/*`/`kubernetes/*`, `helm/*`/`Chart.yaml`/`values.yaml`,
`package.json`, lockfiles, `.env*`, and `deploy*`/`infra*` configs. These elevate the
operation to HIGH risk → approval required.

## Approval binding (§38)

An approval is bound to the **exact operation**. For a PR merge the approval target
includes org / connection / installation / repository / PR number / **head SHA** /
base / merge method / risk. Consequences:

- An approval for PR #10 never authorizes PR #11.
- An approval for one head SHA never authorizes a **changed** head SHA — if the head
  moved since approval, the merge is refused with `CONFLICT` (verified in the e2e
  suite, §38).

## Idempotency (§39)

Non-idempotent mutations (`issue.create`, `pull-request.create`, `pull-request.merge`,
`actions.run.rerun`, `file.update`) are **never blindly retried**. Idempotent updates
(`issue.update`, `pull-request.update`) are marked `isIdempotent: true`.
