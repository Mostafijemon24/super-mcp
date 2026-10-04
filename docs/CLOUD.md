# Cloud & DevOps Provider Foundation

Phase 13 adds a read-only infrastructure layer on the same pipeline as every other
Super MCP provider:

```text
Provider → Connection → Registry → Authorization → Policy → Approval → Execute → Verify → Audit
```

There is one `ProviderRegistry`, one `ToolRegistry`, and one `ToolExecutor`. There is
no second cloud registry and no generic cloud client.

## Packages

| Package | Role |
| --- | --- |
| `@super-mcp/cloud` | Shared resource identity, pagination caps, future mutation categories, approval binding. No HTTP. |
| `@super-mcp/aws` | AWS role assumption and read-only inventory. |
| `@super-mcp/cloudflare` | Cloudflare API-token inventory. |

Providers do not share one API. They share the execution boundary.

## What this phase observes

AWS: accounts, EC2, ECS, ECR, S3 bucket metadata, allowlisted CloudWatch metrics,
Route 53, CloudFormation stack status, and a bounded health summary.

Cloudflare: accounts, zones, DNS records, Worker metadata, R2 bucket metadata, SSL
status, and a bounded health summary.

## What this phase does not do

No shell, Terraform, kubectl, SSH, or Docker. No production deployment. No DNS
writes. No object download. No stack or service mutation. See
[`CLOUD_VERIFICATION.md`](./CLOUD_VERIFICATION.md) and [`PHASE_13.md`](./PHASE_13.md).

A GitHub repository and a cloud resource are never linked because their names match.
`namesImplyDeploymentRelationship` is constantly false.
