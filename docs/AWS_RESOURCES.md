# AWS tools

All tools are `READ` risk, registered as category `CLOUD`, and executed by the
shared `ToolExecutor`.

| Tool | Notes |
| --- | --- |
| `aws.connection.test` | Live `GetCallerIdentity`. |
| `aws.accounts.list` | Stored account inventory. |
| `aws.ec2.instances.list` / `aws.ec2.instance.get` | Id or unique `Name` tag. Duplicate names → `REQUIRES_INPUT`. |
| `aws.ecs.clusters.list` | Cluster status counts. |
| `aws.ecs.services.list` / `aws.ecs.service.get` | One cluster is used only when it is the only cluster. |
| `aws.ecr.repositories.list` / `aws.ecr.repository.get` | Metadata and `scanOnPush` when present. No image push or delete. |
| `aws.s3.buckets.list` / `aws.s3.bucket.get` | Name, creation time, region. No object APIs. |
| `aws.cloudwatch.metrics.list` / `aws.cloudwatch.metric.get` | Allowlisted namespaces only. No metric math. |
| `aws.route53.zones.list` / `aws.route53.zone.get` / `aws.route53.records.list` | Read-only DNS. |
| `aws.cloudformation.stacks.list` / `aws.cloudformation.stack.get` | Status and output keys. `DELETE_COMPLETE` stacks are omitted. Output values are omitted. |
| `aws.health.summary` | Identity plus counts from EC2, ECS, ECR, S3, Route 53, and CloudFormation. A source the connection cannot read is `unavailable`, not a crash. |

## CloudWatch bounds

Namespaces: `AWS/EC2`, `AWS/ECS`, `AWS/ECR`, `AWS/S3`, `AWS/ELB`,
`AWS/ApplicationELB`, `AWS/NetworkELB`, `AWS/Route53`.

Metric names reject spaces, parentheses, and `SEARCH` / `METRICS` / `SELECT`.
Period is a multiple of 60 between 60 and 86400. The window is at most 7 days and
500 datapoints. `GetMetricStatistics` is used, not a metric-expression API.

## Pagination and retry

List calls stop at 10 pages or 500 items. The AWS SDK client sets `maxAttempts: 2`.
Throttling (`429`, `ThrottlingException`, `TooManyRequestsException`,
`RequestLimitExceeded`) becomes `RATE_LIMITED`. Access denied becomes
`SCOPE_REQUIRED`. Expired or unrecognized credentials become `CONNECTION_REVOKED`.
Raw AWS error text is not returned.
