# Deployment security

The destination is the binding. A request that adds `accountId`, `roleArn`, `region`, `cluster`, or `service` fails schema validation. User input does not become an arbitrary ARN passed to `UpdateService`.

Cross-tenant reads and executes return `NOT_FOUND` and do not call GitHub or AWS. RLS on the app role requires the binding's connections to be visible in the current organization. Deployment events are insert-only. Audit and deployment logs omit AWS keys, STS session tokens, and GitHub installation tokens. The gateway logger redacts secrets. Tests fail if canary secrets appear in tool output, logs, or audit.

Approval is bound to the exact commit, workflow run, current task definition, target task definition, image digest, account, region, cluster, and service. A live task definition that differs from the approved snapshot is `CONFLICT` and is not deployed.

Concurrency uses `deployment_locks` keyed by organization, AWS connection, region, cluster ARN, and service ARN. Idempotency is a unique `(organization_id, idempotency_key)` on `deployments`. The key is the SHA-256 of organization, binding, commit, target task definition, and environment.

The executor order is unchanged: resolve, status, authorize, validate, policy, connection and scope, provider, approval, execute, audit. Deployment code does not open the database except through the tenant-scoped store, and it does not call AWS except through the existing AWS service.

No generic cloud proxy, shell, Terraform, SSH, kubectl, Docker build, or Docker push was added.
