# Deployment rollback security

The rollback target is a deployment id resolved inside the caller's organization. Another tenant's id is `NOT_FOUND`, and ECS is not called.

The request cannot name an AWS account, role, region, cluster, service, task definition, or health URL. Those fields are `BLOCKED`. The task definition written to ECS is the `targetTaskDefinition` stored on the verified-good row. `UpdateService` still receives only cluster, service, and that task definition.

A candidate from another binding, account, region, or ECS service is `BLOCKED`. A row that was never verified, or that was invalidated, is `ROLLBACK_NOT_AVAILABLE`.

Before the mutation, Super MCP re-reads the service. If the live task definition differs from the approved snapshot, or the binding was disabled, or the target artifact is no longer active, the result is `CONFLICT` and ECS is not changed.

Health refresh and AWS-managed observation do not mutate the service. Circuit-breaker settings are read, including failure count and threshold when the service-deployment API returns them. Phase 15 does not enable the breaker or turn on ECS rollback.

Audit events record the deployment, health evidence, rollback target, and outcome. They do not record AWS keys, STS session tokens, or GitHub tokens. Cross-tenant reads of deployments and verified-good rows return nothing under row level security.
