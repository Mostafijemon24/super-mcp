# Meta Ads — Businesses & Ad Accounts

A tenant may have multiple Meta identities, Business Portfolios, and ad accounts
(§8). The architecture never assumes one organization = one Meta account.

## Discovery

On connect (and on demand), `MetaAdsService.discoverAssets` fetches:

- `GET /me/businesses` → Business Portfolios (`MetaBusinessResolver`/`parseBusinesses`)
- `GET /me/adaccounts` → ad accounts (`MetaAdAccountResolver`/`parseAdAccounts`)

Both are normalized and persisted on the connection's `account` JSONB — no new
website/account model, no new DB table (§53).

## Business resolution (§9)

`MetaBusinessResolver.resolve`:

| Situation | Behavior |
| --- | --- |
| explicit `businessId` | validate against accessible set; unknown → `NOT_FOUND` |
| exactly one | that one |
| multiple, none specified | `REQUIRES_INPUT` with candidates |
| none | `NOT_FOUND` |

The first business is **never** silently selected.

## Ad account resolution (§10, §11)

`MetaAdAccountResolver.resolveTarget` normalizes `act_…`/bare ids and resolves:

| Situation | Behavior |
| --- | --- |
| explicit `adAccountId` | validate against accessible set; unknown → `NOT_FOUND` |
| exactly one | that one |
| multiple, none specified | `REQUIRES_INPUT` with concrete candidates |
| none | `NOT_FOUND` |

The AI must **never** silently choose the first/newest/largest/last account (§11).
"Show my campaigns" with multiple accounts → `REQUIRES_INPUT`.

A `MetaAdAccount` carries `id`, `actId`, `name`, `currency`, `timezoneName`,
`accountStatus`, `businessId`, `connectionId`.

## Target validation chain (§52)

Every operation validates:

```
organization → connection → accessible ad account → target resource
```

- The connection is fetched **scoped by organization** (cross-tenant → `NOT_FOUND`).
- The ad account must be in the connection's accessible set.
- A node (campaign/ad set/ad) is validated to belong to the resolved account via
  its `account_id` (IDOR-safe; mismatch → `NOT_FOUND`, no existence leak).

## Strict target fidelity (§19, §70)

`MetaAdsService.findCampaignByName` resolves a campaign by name with strict
fidelity: zero matches → `NOT_FOUND`; **multiple same-named campaigns →
`REQUIRES_INPUT`** with candidate ids. Mutation tools take an explicit id, so a
same-name collision can never cause a silent wrong-target mutation.
