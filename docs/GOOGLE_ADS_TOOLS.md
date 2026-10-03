# Google Ads — Tool Catalog

14 tools, all registered into the **shared** `ToolRegistry` and executed through
the **one** `ToolExecutor` pipeline. Every tool declares `category: ADS`,
`providerId: "google-ads"`, `requiresConnection: "google-ads"`, granular
`permissions`, and connection `scopes`. See `packages/google-ads/src/tools.ts`.

## Reads (`READ`, idempotent, no approval)

| Tool | Permission | Scope | Purpose |
| --- | --- | --- | --- |
| `googleads.connection.test` | `googleads.account.read` | ACCOUNT_READ | Real authorized API call to the resolved customer |
| `googleads.accounts.list` | `googleads.account.read` | ACCOUNT_READ | List org connections + selected customer |
| `googleads.accounts.hierarchy` | `googleads.account.read` | ACCOUNT_READ | Accessible customer/MCC hierarchy |
| `googleads.account.get` | `googleads.account.read` | ACCOUNT_READ | Resolve + return the target customer (deterministic) |
| `googleads.campaigns.list` | `googleads.campaign.read` | CAMPAIGN_READ | List campaigns |
| `googleads.campaign.get` | `googleads.campaign.read` | CAMPAIGN_READ | One campaign by id |
| `googleads.adgroups.list` | `googleads.adgroup.read` | ADGROUP_READ | List ad groups |
| `googleads.keywords.list` | `googleads.keyword.read` | KEYWORD_READ | List keywords |
| `googleads.budgets.list` | `googleads.budget.read` | BUDGET_READ | List campaign budgets |
| `googleads.reporting.query` | `googleads.reporting.read` | REPORTING_READ | Validated metrics report (no raw GAQL) |
| `googleads.mutation.verify` | `googleads.campaign.read` | CAMPAIGN_READ | Re-read live state to confirm a mutation |

## Planning (`LOW`, read-only)

| Tool | Permission | Scope | Purpose |
| --- | --- | --- | --- |
| `googleads.campaign.plan` | `googleads.campaign.plan` | BUDGET_READ | Read current budget, compute delta + risk. **No change.** |

## Mutations (`HIGH`, approval-gated, independently verified)

| Tool | Permission | Scope | Purpose |
| --- | --- | --- | --- |
| `googleads.campaign.update` | `googleads.campaign.write` | CAMPAIGN_WRITE | Update ONE campaign's status (ENABLED/PAUSED/REMOVED) |
| `googleads.budget.update` | `googleads.budget.write` | BUDGET_WRITE | Update ONE campaign budget's daily amount (guardrail-checked) |

Both mutations set `requiresApproval: true`, `isIdempotent: false`,
`supportsVerification: true`, and provide a `verify` hook that **re-reads** live
state after execution (see [`GOOGLE_ADS_VERIFICATION.md`](./GOOGLE_ADS_VERIFICATION.md)).

## Reporting query model (no raw GAQL)

`googleads.reporting.query` accepts a **validated** model only — never a GAQL
string from the AI:

- `resource`: one of `campaign`, `ad_group`, `keyword_view` (allowlisted).
- `fields`: 1–20 **allowlisted** friendly field names (mapped to GAQL via
  `FIELD_MAP`); unknown fields are rejected.
- `dateRange`: a preset (`TODAY`, `YESTERDAY`, `LAST_7_DAYS`, `LAST_30_DAYS`, …)
  or `CUSTOM` with `startDate`/`endDate` (ISO; range ≤ 366 days; start ≤ end).
- `orderBy`, `limit` (≤ 10,000; default 1,000).

The service builds the GAQL + field mask server-side (`buildReportQuery`).

## Permissions → roles

Granular `googleads.*` permissions (no single `googleads.admin`):

- **DEVELOPER**: the 6 reads.
- **OPERATOR**: reads + `campaign.plan`.
- **MANAGER**: reads + plan + `campaign.write` + `budget.write` + `connect`.
- **OWNER/ADMIN**: all (via `ALL`).

Connection **scopes** are distinct from RBAC permissions. A missing scope yields
`SCOPE_REQUIRED` — there is no silent downgrade.
