# GitHub & Developer Operations Provider

The GitHub vertical (`@super-mcp/github`, Phase 12) is Super MCP's source-control and
CI/CD foundation. It is a first-class provider on the one universal pipeline —
Provider → Connection → Registry → Authorization → Policy → Approval → Execute →
Verify → Audit — with **no bypass** and **no arbitrary GitHub API surface**.

## Hierarchy

```
GitHub Account (installation)
  → Organization
    → Repository
      → Branch / Commit
      → Issue
      → Pull Request → Checks
      → GitHub Actions (workflow runs)
      → Deployment (read-only)
      → Release (read-only)
      → File (read / conditional update)
```

## Design pillars

- **GitHub App installation** authentication (not PAT-first); short-lived (1-hour)
  installation tokens minted from the App's RSA key. See [`GITHUB_AUTH.md`](./GITHUB_AUTH.md).
- **No arbitrary API**: there is no `github.request` / `github.graphql` /
  `github.fetch` / raw endpoint tool. Every operation is a typed method +
  explicit tool (§7).
- **Tenant + installation isolation**: every repository is resolved against the
  installation's accessible set, scoped to the Super MCP organization. See
  [`GITHUB_SECURITY.md`](./GITHUB_SECURITY.md).
- **Read-after-write verification**: an HTTP 2xx is never proof. See
  [`GITHUB_VERIFICATION.md`](./GITHUB_VERIFICATION.md).
- **Approval-gated high-risk ops**: PR merge, Actions rerun, file update. See
  [`GITHUB_POLICY.md`](./GITHUB_POLICY.md).

## Related docs

- [`GITHUB_AUTH.md`](./GITHUB_AUTH.md) — authentication + verified API assumptions + ADRs.
- [`GITHUB_INSTALLATIONS.md`](./GITHUB_INSTALLATIONS.md) — installations/accounts/orgs.
- [`GITHUB_REPOSITORIES.md`](./GITHUB_REPOSITORIES.md) — repository resolution.
- [`GITHUB_TOOLS.md`](./GITHUB_TOOLS.md) — the full tool catalog.
- [`GITHUB_ACTIONS.md`](./GITHUB_ACTIONS.md) — checks + Actions + deployments.
- [`GITHUB_POLICY.md`](./GITHUB_POLICY.md) — risk, policy, approval binding.
- [`GITHUB_SECURITY.md`](./GITHUB_SECURITY.md) — isolation, SSRF, secrets.
- [`GITHUB_VERIFICATION.md`](./GITHUB_VERIFICATION.md) — independent verification.
- [`GITHUB_LIMITATIONS.md`](./GITHUB_LIMITATIONS.md) — non-goals + known limits.
- [`PHASE_12.md`](./PHASE_12.md) — the phase report.
- [`REFERENCE_PROVIDER_CONTRACT.md`](./REFERENCE_PROVIDER_CONTRACT.md) — the pipeline contract.
