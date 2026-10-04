# AWS provider

`@super-mcp/aws` is a read-only inventory provider. Customer long-lived access keys
are not a connection type.

```text
Super MCP organization
  → AWS connection
    → approved account + IAM role ARN
      → STS AssumeRole (external ID required)
        → temporary credentials (memory only, ~1 hour)
          → typed control plane
```

Tools are listed in [`AWS_RESOURCES.md`](./AWS_RESOURCES.md). Authentication is in
[`AWS_AUTH.md`](./AWS_AUTH.md).

Global signing region `us-east-1` (or the partition equivalent) is used only for
STS, S3 `ListBuckets`, and Route 53. It is not a fallback when an EC2, ECS, ECR,
CloudWatch, or CloudFormation call has no region. An omitted region is the single
approved region, or `REQUIRES_INPUT` when several are approved. Unknown regions are
`VALIDATION`. Unapproved regions are `FORBIDDEN`. None of those paths call STS.

S3 and R2-style object bodies are out of scope. CloudFormation output **values** are
omitted (keys only) because outputs can hold secrets. ECR `imageCount` is omitted;
listing every image is unbounded. `scanOnPush` is returned when the repository
description includes it. Stack drift detection is not started — `DetectStackDrift`
would be a mutation.
