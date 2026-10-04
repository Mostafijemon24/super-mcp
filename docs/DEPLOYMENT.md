# Deployment

Phase 14 executes one path:

```text
GitHub repository
  → deployment binding
    → exact commit SHA
      → GitHub checks (and a workflow run when required)
        → exact ECS task definition
          → authorization, policy, approval
            → ECS UpdateService (task definition only)
              → independent ECS read
                → DEPLOYED | PENDING_VERIFICATION | VERIFICATION_FAILED
```

Super MCP does not build or push images. CI/CD registers the task definition. Super MCP authorizes a change from one exact commit to one exact task definition on one bound ECS service, then reads ECS again.

The request may name `bindingId`, `commitSha`, `taskDefinitionArn`, and an optional `workflowRunId`. Account, region, cluster, service, ECR repository, and task-definition family come from the binding.

Tools:

- `deployment.binding.create`
- `deployment.binding.get`
- `deployment.binding.list`
- `deployment.binding.update` (rename only)
- `deployment.binding.disable`
- `deployment.plan`
- `deployment.execute`
- `deployment.verify`
- `deployment.mutation.verify`

There is no `deployment.request`, `cloud.deploy`, `aws.deploy`, `aws.request`, `ecs.request`, or `github.request`.

See [`DEPLOYMENT_BINDINGS.md`](./DEPLOYMENT_BINDINGS.md), [`DEPLOYMENT_AUTH.md`](./DEPLOYMENT_AUTH.md), [`DEPLOYMENT_POLICY.md`](./DEPLOYMENT_POLICY.md), [`DEPLOYMENT_VERIFICATION.md`](./DEPLOYMENT_VERIFICATION.md), and [`AWS_ECS_DEPLOYMENT.md`](./AWS_ECS_DEPLOYMENT.md).
