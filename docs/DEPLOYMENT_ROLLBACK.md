# Deployment rollback

A rollback restores one verified-good deployment artifact. It does not mean "the previous task-definition revision."

```text
failed deployment
  → most recent VERIFIED_GOOD row for the same binding and ECS service
    → exact task definition ARN and image digest from that row
      → approval
        → ECS UpdateService (task definition only)
          → independent ECS read
            → ROLLED_BACK | ROLLBACK_PENDING_VERIFICATION | ROLLBACK_FAILED | RECOVERY_FAILED
```

`deployment.rollback.plan` takes `deploymentId` and an optional `rollbackTargetDeploymentId`. When the target is omitted, Super MCP selects the newest verified-good deployment for that binding, account, region, and ECS service. A caller-supplied task definition, account, role, region, cluster, service, or health URL is `BLOCKED`.

The target must be verified-good, not invalidated, and must belong to the same binding, account, region, and service. Anything else is `BLOCKED` or `ROLLBACK_NOT_AVAILABLE`. The task definition must still be `ACTIVE`, and the image digest must still exist in the bound ECR repository. A missing revision or digest is `ROLLBACK_NOT_AVAILABLE` on the plan. If that changes after approval, execution is `CONFLICT`.

The failed deployment row is not rewritten. The rollback is a new row with `operation = ROLLBACK`, `provenance = SUPER_MCP`, and `sourceDeploymentId` pointing at the failure.

A repeated request for the same failed deployment returns the stored Super MCP recovery row and does not call `UpdateService` again. Staging and production both require approval, because the tool risk is `HIGH`.

There is no automatic Super MCP rollback, and a failed rollback does not start another one.
