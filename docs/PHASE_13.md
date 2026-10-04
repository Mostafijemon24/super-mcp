# Phase 13 — Cloud & DevOps Provider Foundation

## Status

Implemented on commit (see the phase report). Read-only AWS and Cloudflare
providers on the shared executor. No database migration.

## Decisions

Recorded in [`CLOUD_AUTH.md`](./CLOUD_AUTH.md), [`AWS_AUTH.md`](./AWS_AUTH.md), and
[`CLOUDFLARE_AUTH.md`](./CLOUDFLARE_AUTH.md):

1. Shared cloud types, separate provider APIs.
2. AWS temporary credentials via STS `AssumeRole` and a Super MCP external id.
3. Cloudflare account API tokens in the vault, bearer auth only.
4. No arbitrary cloud API and no shell.
5. Account, role, and zone isolation before provider calls.

There is no `docs/adr/` directory. These decisions follow the Phase 12 pattern of
living in the provider docs.

## Runtime

Without platform AWS keys the gateway logs `LIVE AWS CREDENTIALS NOT CONFIGURED`.
Without database and vault keys it logs `LIVE CLOUDFLARE CREDENTIALS NOT CONFIGURED`.
Neither path fabricates accounts, zones, or health.

## Non-goals

Terraform, kubectl, SSH, shell, deployment, rollback, IAM mutation, token creation,
DNS writes, S3/R2 object access, EC2 termination, ECS deploys, and CloudFormation
changes. The next deployment phase can bind GitHub artifacts to these resource
identities explicitly. Name similarity is not a link.

## Recommended next phase

A deployment-execution phase that consumes this inventory: an explicit
repository → account → region → service binding, then a single approval-gated
change with read-after-write verification. Not a general cloud proxy.
