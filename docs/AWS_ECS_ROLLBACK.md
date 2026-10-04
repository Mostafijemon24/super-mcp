# AWS ECS rollback

Phase 15 reads two ECS views and writes one field.

`DescribeServices` still supplies rollout state: `IN_PROGRESS`, `COMPLETED`, or `FAILED`. `ListServiceDeployments` and `DescribeServiceDeployments` supply the service-deployment status and the circuit breaker status, failure count, and threshold. The read is one page of at most 10 deployments for the bound service. It is not a general ECS query.

The only mutation remains `UpdateService` with the bound cluster, the bound service, and one task definition ARN. Desired count, networking, load balancers, deployment configuration, and the circuit breaker are not inputs. The client still uses `maxAttempts: 1`.

If the service's circuit breaker has rollback enabled, ECS may roll back to its last completed deployment by itself. Super MCP records that as `AWS_MANAGED` and does not send a second `UpdateService`. That AWS target is not automatically treated as verified-good. It becomes `AWS_MANAGED_ROLLED_BACK` only when the landed task definition is already a Super MCP verified-good artifact for this binding and the service is steady.

Super MCP's own rollback target is the newest verified-good deployment record, which can be older than ECS's last completed revision when that revision was never verified. The image digest is the one stored on that record. It is not resolved again from a tag.

No EventBridge bus is required. The stored service-deployment status is the hook a later event consumer would update.
