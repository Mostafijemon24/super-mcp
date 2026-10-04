# GitHub Checks, Actions, Deployments & Releases

## Checks (`github.checks.list`)

Lists check runs for a ref (commit SHA / branch). Read-only. Used to inspect CI
status before deciding on a merge.

## Actions / workflow runs

- `github.actions.runs.list` — list workflow runs (paginated, bounded).
- `github.actions.run.get` — one run (status, conclusion, `runAttempt`).
- `github.actions.run.rerun` — **HIGH risk, approval-gated**, re-runs a workflow.

### Rerun verification is `PENDING_VERIFICATION` (§28, §40)

A rerun kicks off asynchronous work. Super MCP cannot synchronously prove the
workflow *succeeded*, so a rerun returns `PENDING_VERIFICATION`. The
`github.mutation.verify` hook confirms only that the run became active / the
attempt counter advanced — **never** that the run concluded successfully.
Equating "triggered" with "succeeded" is explicitly forbidden.

## Deployments (`github.deployments.list`) — READ ONLY

Deployments are **read-only** in this phase. There is **no tool to trigger a
deployment** (§26, §57). Production deployment orchestration is out of scope and is
deferred to the Cloud/DevOps phase.

## Releases (`github.releases.list`) — read-only

Releases are listed only. No create/edit/delete of releases in this phase.
