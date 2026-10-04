# AWS ECS deployment

The only AWS mutation in Phase 14 is ECS `UpdateService` with three fields:

- `cluster` — the bound cluster
- `service` — the bound service
- `taskDefinition` — the approved task-definition ARN

`ecsTaskDefinitionUpdateInput` returns a new object with exactly those keys. Desired count, network configuration, load balancers, capacity providers, service registries, deployment configuration, and Service Connect are not inputs.

The task definition must already exist and be `ACTIVE`. Its family must equal the binding family. Its ARN account, region, and partition must equal the binding; a foreign account is `NOT_FOUND` before `DescribeTaskDefinition`. The bound container must exist. Its image must be:

```text
{account}.dkr.ecr.{region}.amazonaws.com/{repository}@sha256:{64 hex}
```

`aws-cn` uses `amazonaws.com.cn`. Tags, including `latest` and `prod`, are `BLOCKED` in staging and production. A tag is not rewritten to a digest. If ECR does not list that digest, the result is `BLOCKED`.

The service's circuit breaker is read and included on the plan. Phase 14 does not enable it, change it, or turn on ECS rollback.

Authentication reuses the Phase 13 connection, vault, external id, and STS `AssumeRole`. Temporary credentials stay in memory. The deployment service does not accept a caller-supplied role ARN or a provider endpoint.

This does not prove that the image was built from the commit. Phase 14 records the commit, the checks, the workflow run when supplied, the task definition, and the image digest. Signed build provenance is a later capability.
