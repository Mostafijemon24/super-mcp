# Federation policy

`assessFederation` is an adapter in the existing policy module. There is no separate federation policy engine. The version is `federation-policy-1`.

The decision is:

- `BLOCKED` risk → `BLOCK`
- disabled or `REVIEW_REQUIRED` → `REVIEW`
- a mutation, or risk `HIGH` or `MEDIUM` → `APPROVAL`
- otherwise → `ALLOW`

Trust does not change the decision. External output that says `policy=ALLOW` or `approved=true` is data in the tool content. The policy field on the result is the internal decision.

High and medium external tools also set `requiresApproval` on the registry definition, so `ToolExecutor` stops before the handler when the caller has no approval. The handler checks the approval again and requires:

- organization id
- federation server id
- external tool id
- schema hash
- input hash
- risk
- policy version

A mismatch is `CONFLICT`. Enabling a high or mutation tool uses the input hash `enable`.

Default limits are a 5 second timeout, 65,536 output bytes, and 30 calls per minute for each organization, server, and tool. Three failures open a per-server circuit for 30 seconds. The circuit only stops availability. It does not skip authorization.

Mutations are not retried. An idempotent annotation from the external server is ignored.
