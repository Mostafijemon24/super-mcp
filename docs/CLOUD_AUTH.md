# Cloud authentication decisions

Verified against current vendor docs in October 2026. Details live in
[`AWS_AUTH.md`](./AWS_AUTH.md) and [`CLOUDFLARE_AUTH.md`](./CLOUDFLARE_AUTH.md).

## ADR — Cloud provider abstraction

`@super-mcp/cloud` defines `CloudResourceReference`, list caps (10 pages / 500
items), metric caps (7 days / 500 datapoints), future mutation categories, and
`CloudApprovalTarget`. It does not expose `request`, `fetch`, `execute`, or `proxy`.
Adding Azure or GCP later means a new provider package and tools, not a change to
`ToolExecutor`.

## ADR — No arbitrary cloud API

Tool ids such as `cloud.request`, `aws.cli`, and `aws.sts.assume-any-role` are
forbidden. Each operation is a typed tool. The AWS SDK adapter and the Cloudflare
client keep their HTTP helpers private.

## ADR — Cloud resource isolation

A connection belongs to one Super MCP organization. Account ids, role ARNs, and
zone ids are resolved against that connection before any provider call. A miss is
`NOT_FOUND` and does not enumerate the other tenant. Multiple connections are not
auto-selected for regional operations (`REQUIRES_INPUT`).

## Future mutation policy

`futureMutationPolicy` classifies every planned category (DNS, compute, container
deployment, storage, network, infrastructure, production deployment, destructive) as
`HIGH` and `requiresApproval: true`. No mutation tool is registered in this phase.
Approval identity is `buildCloudApprovalTarget`: provider, connection, account,
region, service, resource, ARN, operation, requested state, and risk. A different
ARN does not match.
