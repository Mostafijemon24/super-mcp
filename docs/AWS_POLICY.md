# AWS policy

Phase 13 tools are `READ`. They do not set `requiresApproval`. The shared
`DefaultPolicyEngine` still runs; there is no AWS-specific policy engine.

Permissions (no `aws.admin`):

```text
aws.connection.read
aws.accounts.read
aws.ec2.read
aws.ecs.read
aws.ecr.read
aws.s3.read
aws.cloudwatch.read
aws.route53.read
aws.cloudformation.read
aws.health.read
aws.connect
```

VIEWER, OPERATOR, DEVELOPER, and MANAGER hold the read permissions. `aws.connect`
is limited to OWNER, ADMIN, MANAGER, and DEVELOPER. A missing read permission is
`UNAUTHORIZED` at the executor. A missing connection scope is `SCOPE_REQUIRED`
before STS. IAM `AccessDenied` on a live call is also `SCOPE_REQUIRED`.

Connect can narrow `services`. Omitted services grant every read scope above.
The IAM role remains the AWS-side boundary.

Future mutations must use `futureMutationPolicy` (HIGH, approval required) and
`buildCloudApprovalTarget`. This phase does not register those tools.
