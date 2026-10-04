# Meta Ads — Tool Catalog

16 granular tools (§12, §36, §37), all registered into the **shared** `ToolRegistry`
and executed through the **one** `ToolExecutor` (§38). There is **no**
`metaads.graph.query`, `metaads.fetch`, `metaads.raw.update`, or any
arbitrary-endpoint tool.

## Connection / discovery (provider `meta-ads`)

| Tool | Risk | Permission | Scope | Purpose |
| --- | --- | --- | --- | --- |
| `metaads.connection.test` | READ | `metaads.account.read` | `metaads.account.read` | Real authorized probe of token + resolved account |
| `metaads.businesses.list` | READ | `metaads.business.read` | `metaads.business.read` | List accessible Business Portfolios |
| `metaads.accounts.list` | READ | `metaads.account.read` | `metaads.account.read` | List accessible ad accounts |
| `metaads.account.get` | READ | `metaads.account.read` | `metaads.account.read` | Resolve the target ad account (REQUIRES_INPUT if ambiguous) |

## Hierarchy reads

| Tool | Permission | Scope |
| --- | --- | --- |
| `metaads.campaigns.list` / `metaads.campaign.get` | `metaads.campaign.read` | `metaads.campaign.read` |
| `metaads.adsets.list` / `metaads.adset.get` | `metaads.adset.read` | `metaads.adset.read` |
| `metaads.ads.list` / `metaads.ad.get` | `metaads.ad.read` | `metaads.ad.read` |

## Insights

| Tool | Risk | Permission | Scope |
| --- | --- | --- | --- |
| `metaads.insights.query` | READ | `metaads.insights.read` | `metaads.insights.read` |

Validated level/metrics/breakdowns/date-range model — see [`META_ADS_INSIGHTS.md`](./META_ADS_INSIGHTS.md).

## Planning (read-only)

| Tool | Risk | Permission |
| --- | --- | --- |
| `metaads.campaign.plan` | LOW | `metaads.campaign.plan` |

Produces a plan only; creates nothing; reports missing required inputs (§18).

## Mutations (HIGH risk, approval-gated, independently verified)

| Tool | Permission | Scope | Changes |
| --- | --- | --- | --- |
| `metaads.campaign.update` | `metaads.campaign.write` | `metaads.campaign.write` | ONE campaign `status` (ACTIVE/PAUSED) |
| `metaads.adset.update` | `metaads.adset.write` | `metaads.adset.write` | ONE ad set `status` (ACTIVE/PAUSED) |
| `metaads.budget.update` | `metaads.budget.write` | `metaads.budget.write` | ONE daily budget (campaign CBO or ad set) |

All mutations: `requiresApproval: true`, `supportsVerification: true`,
`isIdempotent: false`. The mutation surface is deliberately narrow (§20, §21);
unsupported fields → `CAPABILITY_NOT_SUPPORTED`.

## Verification

| Tool | Risk | Permission |
| --- | --- | --- |
| `metaads.mutation.verify` | READ | `metaads.campaign.read` |

Independently re-reads live state for a campaign status, ad set status, or budget.

## Permissions → roles (§34)

Granular `metaads.*` — **no** `metaads.admin`:

- **VIEWER/DEVELOPER**: the 6 `metaads.*.read` permissions.
- **OPERATOR**: reads + `metaads.campaign.plan`.
- **MANAGER**: reads + plan + `metaads.campaign.write` + `metaads.adset.write` +
  `metaads.budget.write` + `metaads.connect`.
- **OWNER/ADMIN**: all.

## Connection scopes (§35)

Each tool declares the connection capability scope it needs. Missing scope →
`SCOPE_REQUIRED` (no silent downgrade); missing connection → `CONNECTION_REQUIRED`.
