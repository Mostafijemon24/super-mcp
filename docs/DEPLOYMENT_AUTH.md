# Deployment authorization

Permissions, with no `deployment.admin`:

| Permission | VIEWER | OPERATOR | DEVELOPER | MANAGER | OWNER / ADMIN |
| --- | --- | --- | --- | --- | --- |
| `deployment.binding.read` | yes | yes | yes | yes | yes |
| `deployment.binding.create` | | | | yes | yes |
| `deployment.binding.update` | | | | yes | yes |
| `deployment.plan` | | yes | yes | yes | yes |
| `deployment.execute` | | | | yes | yes |

`deployment.execute` is not granted to every role that can read or plan.

Tools that call AWS require the organization's AWS connection and the `aws.ecs.read` scope. Create, plan, and execute also require `aws.ecr.read`. There is no `aws.ecs.write` scope. If the assumed role cannot call `UpdateService`, AWS `AccessDenied` maps to `SCOPE_REQUIRED`.

The deployment input cannot carry an access key, secret key, session token, or role ARN. AssumeRole still uses the connection's approved role and external id. Binding create and execute both require the GitHub connection and the AWS connection to belong to the same organization.

`deployment.execute` is `HIGH` and `requiresApproval`. The executor rejects a missing approval with `APPROVAL_REQUIRED` before the handler runs. The handler then compares the approval object to the binding and the live ECS service. A mismatch is `CONFLICT`.
