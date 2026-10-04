# Meta Ads — Insights (Reporting)

`metaads.insights.query` is a **controlled** reporting abstraction (§15–§17). The
AI never supplies raw Graph parameters or an endpoint path — it chooses from
allowlists that compile into safe `GET /{object}/insights` params.

## Validated inputs

- **level** (required): `account` | `campaign` | `adset` | `ad`.
- **metrics** (required, 1–20): allowlisted friendly names →
  `spend, impressions, reach, clicks, ctr, cpc, cpm, frequency, actions,
  conversions, cost_per_action, action_values, purchase_roas`. Unknown → `VALIDATION`.
- **datePreset**: `TODAY, YESTERDAY, LAST_7_DAYS, LAST_30_DAYS, THIS_MONTH,
  LAST_MONTH, MAXIMUM, CUSTOM`.
- **startDate/endDate** (for `CUSTOM`): `YYYY-MM-DD`, `start ≤ end`, range ≤ 455 days.
  The requested range is **never silently altered** (§17).
- **breakdowns** (≤ 4): `age, gender, country, region, publisher_platform,
  platform_position, device_platform, impression_device`.
- **filters** (≤ 5): allowlisted field (`campaign.id`/`adset.id`/`ad.id`) +
  operator (`EQUAL`/`IN`/`CONTAIN`) — not arbitrary filtering.
- **limit**: ≤ 1000, paginated by the client.

## Object scoping

By default insights are queried against the resolved **ad account**. An explicit
`objectId` must belong to that account — it is validated by reading the node at the
requested level before the insights call (prevents cross-account reporting, §52).

## Transparency, not flattening (§16)

Meta metrics depend on attribution window, reporting level, breakdowns, and
campaign objective. The result therefore ships a `context` object:

```json
{
  "level": "campaign",
  "datePreset": "last_30d",
  "breakdowns": ["age"],
  "accountId": "111",
  "currency": "USD",
  "note": "Metrics depend on attribution window, level, breakdowns and objective; values are not directly comparable across different query contexts."
}
```

Numeric metrics (`spend`, `impressions`, …) are normalized to numbers; structured
metrics (`actions`, `action_values`) are preserved as compact JSON — never flattened
into a single misleading value.

## Normalized rows

Each row is `{ <metric>: number, <dimension>: string, <structured>: json-string }`.
Empty result sets return `[]` (never fabricated data).
