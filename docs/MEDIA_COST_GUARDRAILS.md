# Media cost guardrails

Costs are integer minor units. Floating-point money, `NaN`, infinity, and negative values are rejected. A price that is missing from the registered model is `unknown_cost` and blocks execution. It is not treated as zero.

The estimate is computed from the provider's model table before `generate()`:

```
unit price for the requested size and quality × outputCount
```

OpenAI `gpt-image-1` estimates, in minor units for one image:

| Size | low | medium | high |
| --- | ---: | ---: | ---: |
| 1024x1024 | 2 | 4 | 16 |
| 1536x1024 | 3 | 6 | 24 |
| 1024x1536 | 3 | 6 | 24 |

The fixture model uses 40 for `64x64` and 400 for `128x128` at quality `standard`.

## Default tenant limits

| Limit | Default |
| --- | ---: |
| Max cost per operation | 1000 |
| Max cost per day | 5000 |
| Max output count | 4 |
| Max long edge | 2048 |
| Approval cost | 100 |
| Max jobs per day | 50 |
| Max concurrent jobs | 4 |

Daily spend sums the estimated cost of jobs that already have a provider job id. Jobs that stopped for approval are not counted. A quota or cost failure happens before the provider call.

## Actual cost

If the provider reports an integer actual cost, it is stored. If it does not, the result is `UNKNOWN`, not 0. When a reported actual cost is above `maxCostPerOperationMinor`, the job records `anomaly: cost_over_policy`. A verified job can still be `COMPLETED`. The audit keeps both the estimate and the actual figure. The service does not invent an actual cost to make the operation look inside budget.

Generation is not retried automatically. A retry can spend money. Rate-limit responses include `retryAfterSeconds` when the provider supplied one, and they are not retried in a loop.
