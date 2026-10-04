# Deployment bindings

Migration `packages/database/migrations/0004_deployment_bindings.sql` adds `deployment_bindings`, `deployments`, `deployment_locks`, and append-only `deployment_events`. Row level security uses `app_current_org()`. A binding is visible only when both of its connections are visible in that organization.

A binding stores:

- organization, name, provider `aws_ecs`, environment `staging` or `production`
- GitHub connection, repository id, `owner/name`, installation id
- AWS connection, 12-digit account id, region
- ECS cluster ARN, ECS service ARN, ECR repository ARN
- task-definition family and container name

Environment is an explicit field. A name such as `my-service-prod` does not select production.

Create resolves the GitHub repository through the installation, the AWS account through the connection, and the cluster, service, and ECR repository by a unique name or an exact ARN. Several matches return `REQUIRES_INPUT`. The service's current task-definition family must equal the requested family, and the container must exist on that definition. An unapproved region is `FORBIDDEN`. An unknown region is `VALIDATION`. A resource outside the account or installation is `NOT_FOUND` or `BLOCKED` using the same rules as the AWS and GitHub providers.

The security boundary is immutable. `deployment.binding.update` changes the name only. `deployment.binding.disable` sets `active` to false. A disabled binding returns `FORBIDDEN` and is not deployed.

Another organization's binding id returns `NOT_FOUND` from get, list, update, disable, and execute. The provider is not called.
