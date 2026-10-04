# Plan limits

Defaults:

- 8 steps
- 8 dependencies per step
- 8 tool calls
- 2 replans
- 30 seconds of execution
- 15 minute plan TTL
- 4 concurrent executing plans
- 30 plans per organization per minute
- 2 model proposals, unused by the deterministic planner

Exceeding the step budget returns `PLAN_TOO_COMPLEX` and does not drop steps. Exceeding the tool-call budget is blocked. A repeated plan hash returns `PLANNER_LOOP_DETECTED`.

Cost is an integer minor-unit total. Unknown cost is not treated as zero. When `requireKnownCost` is set, unknown cost blocks the plan. A caller `maxCostMinor` blocks a plan before any provider call.

These limits are hard. A user preference such as "always deploy" does not remove them.
