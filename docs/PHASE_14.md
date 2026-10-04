# Phase 14 — Verified GitHub → AWS ECS deployment

## Status

Implemented. One executable target: a bound GitHub repository and an already-registered ECS task definition. Database migration `0004_deployment_bindings.sql` adds the binding, deployment, lock, and append-only event tables with RLS.

## Decisions

Recorded in [`DEPLOYMENT.md`](./DEPLOYMENT.md), [`DEPLOYMENT_BINDINGS.md`](./DEPLOYMENT_BINDINGS.md), [`DEPLOYMENT_AUTH.md`](./DEPLOYMENT_AUTH.md), [`DEPLOYMENT_POLICY.md`](./DEPLOYMENT_POLICY.md), [`DEPLOYMENT_VERIFICATION.md`](./DEPLOYMENT_VERIFICATION.md), and [`AWS_ECS_DEPLOYMENT.md`](./AWS_ECS_DEPLOYMENT.md):

1. The binding is the destination. The request supplies the binding id, the commit SHA, and the task-definition ARN.
2. Super MCP does not build or push images.
3. Staging and production both require an immutable ECR digest and an approval.
4. `UpdateService` changes only the task definition. Success is a later ECS read, not the API response.
5. There is no automatic rollback.

## Runtime

Without GitHub App credentials the gateway logs `LIVE GITHUB CREDENTIALS NOT CONFIGURED`. Without platform AWS keys it logs `LIVE AWS CREDENTIALS NOT CONFIGURED`. ECS deployment execution stays disabled unless both are configured, and no deployment is simulated.

## Non-goals

Cloudflare deployment, rollback, blue/green, canary, traffic shifting, Kubernetes, Terraform, shell, SSH, kubectl, image build, and arbitrary cloud APIs. Controlled rollback of a previously verified task definition belongs to a later phase.
