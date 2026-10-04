import { z } from "zod";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ToolDefinition,
  type ToolInput,
} from "@super-mcp/registry";
import type { MetricQuery } from "./types.js";
import { AWS_PROVIDER_ID, AWS_SCOPES } from "./scopes.js";
import type { AwsSelector, AwsService } from "./service.js";

const selector = {
  connectionId: z.string().min(1).optional(),
  accountId: z.string().regex(/^\d{12}$/u).optional(),
};
const regional = { ...selector, region: z.string().min(1).max(32).optional() };

function sel(input: ToolInput): AwsSelector {
  return {
    ...(typeof input.connectionId === "string" ? { connectionId: input.connectionId } : {}),
    ...(typeof input.accountId === "string" ? { accountId: input.accountId } : {}),
    ...(typeof input.region === "string" ? { region: input.region } : {}),
  };
}

/**
 * Read-only AWS tools. There is no shell, no Terraform, no arbitrary API, and
 * no mutation. High-risk infrastructure changes belong to a later phase.
 */
export function createAwsTools(service: AwsService): ToolDefinition[] {
  const read = {
    category: ToolCategory.CLOUD,
    providerId: AWS_PROVIDER_ID,
    requiresConnection: AWS_PROVIDER_ID,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    timeoutMs: 30_000,
    riskLevel: ToolRiskLevel.READ,
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
  } as const;

  const tools: ToolDefinition[] = [
    {
      ...read,
      id: "aws.connection.test",
      name: "Test AWS connection",
      description: "Assume the approved role and return the caller identity. Credentials are not returned.",
      inputSchema: z.object(selector),
      permissions: ["aws.connection.read"],
      scopes: [AWS_SCOPES.CONNECTION_READ],
      handler: (input, ctx) => service.testConnection(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.accounts.list",
      name: "List AWS accounts",
      description: "List AWS accounts approved on this organization's connections. Does not return credentials.",
      inputSchema: z.object(selector),
      permissions: ["aws.accounts.read"],
      scopes: [AWS_SCOPES.ACCOUNTS_READ],
      handler: (input, ctx) => service.listAccounts(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.ec2.instances.list",
      name: "List EC2 instances",
      description: "List EC2 instances in an explicit or uniquely approved region. Pagination is bounded.",
      inputSchema: z.object(regional),
      permissions: ["aws.ec2.read"],
      scopes: [AWS_SCOPES.EC2_READ],
      handler: (input, ctx) => service.listInstances(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.ec2.instance.get",
      name: "Get EC2 instance",
      description: "Get one EC2 instance by id or unique Name tag. Ambiguous names require input.",
      inputSchema: z.object({ ...regional, instance: z.string().min(1).max(255) }),
      permissions: ["aws.ec2.read"],
      scopes: [AWS_SCOPES.EC2_READ],
      handler: (input, ctx) => service.getInstance(ctx.principal, sel(input), String(input.instance)),
    },
    {
      ...read,
      id: "aws.ecs.clusters.list",
      name: "List ECS clusters",
      description: "List ECS clusters in the resolved region. Does not deploy or update services.",
      inputSchema: z.object(regional),
      permissions: ["aws.ecs.read"],
      scopes: [AWS_SCOPES.ECS_READ],
      handler: (input, ctx) => service.listClusters(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.ecs.services.list",
      name: "List ECS services",
      description: "List ECS services in a cluster. A single cluster is used when it is the only one.",
      inputSchema: z.object({ ...regional, cluster: z.string().min(1).max(255).optional() }),
      permissions: ["aws.ecs.read"],
      scopes: [AWS_SCOPES.ECS_READ],
      handler: (input, ctx) => service.listServices(ctx.principal, sel(input), typeof input.cluster === "string" ? input.cluster : undefined),
    },
    {
      ...read,
      id: "aws.ecs.service.get",
      name: "Get ECS service",
      description: "Get one ECS service. Does not update desired count or task definitions.",
      inputSchema: z.object({ ...regional, cluster: z.string().min(1).max(255).optional(), service: z.string().min(1).max(255) }),
      permissions: ["aws.ecs.read"],
      scopes: [AWS_SCOPES.ECS_READ],
      handler: (input, ctx) =>
        service.getService(ctx.principal, sel(input), String(input.service), typeof input.cluster === "string" ? input.cluster : undefined),
    },
    {
      ...read,
      id: "aws.ecr.repositories.list",
      name: "List ECR repositories",
      description: "List ECR repositories. Does not delete repositories, push images, or change lifecycle policies.",
      inputSchema: z.object(regional),
      permissions: ["aws.ecr.read"],
      scopes: [AWS_SCOPES.ECR_READ],
      handler: (input, ctx) => service.listRepositories(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.ecr.repository.get",
      name: "Get ECR repository",
      description: "Get ECR repository metadata. Image contents are not returned.",
      inputSchema: z.object({ ...regional, repository: z.string().min(1).max(255) }),
      permissions: ["aws.ecr.read"],
      scopes: [AWS_SCOPES.ECR_READ],
      handler: (input, ctx) => service.getRepository(ctx.principal, sel(input), String(input.repository)),
    },
    {
      ...read,
      id: "aws.s3.buckets.list",
      name: "List S3 buckets",
      description: "List S3 bucket metadata. Object download, upload, and delete are not available.",
      inputSchema: z.object(selector),
      permissions: ["aws.s3.read"],
      scopes: [AWS_SCOPES.S3_READ],
      handler: (input, ctx) => service.listBuckets(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.s3.bucket.get",
      name: "Get S3 bucket",
      description: "Get S3 bucket metadata and region. Object contents are not returned.",
      inputSchema: z.object({ ...selector, bucket: z.string().min(1).max(255) }),
      permissions: ["aws.s3.read"],
      scopes: [AWS_SCOPES.S3_READ],
      handler: (input, ctx) => service.getBucket(ctx.principal, sel(input), String(input.bucket)),
    },
    {
      ...read,
      id: "aws.cloudwatch.metrics.list",
      name: "List CloudWatch metrics",
      description: "List metrics in an allowlisted namespace. Metric math and search expressions are rejected.",
      inputSchema: z.object({ ...regional, namespace: z.string().min(1).max(255) }),
      permissions: ["aws.cloudwatch.read"],
      scopes: [AWS_SCOPES.CLOUDWATCH_READ],
      handler: (input, ctx) => service.listMetrics(ctx.principal, sel(input), String(input.namespace)),
    },
    {
      ...read,
      id: "aws.cloudwatch.metric.get",
      name: "Get CloudWatch metric",
      description: "Get datapoints for an allowlisted metric over a bounded time range (max 7 days, 500 points).",
      inputSchema: z.object({
        ...regional,
        namespace: z.string().min(1).max(255),
        metricName: z.string().min(1).max(255),
        statistic: z.enum(["Average", "Sum", "Minimum", "Maximum", "SampleCount"]),
        periodSeconds: z.number().int().min(60).max(86_400),
        startTime: z.string().min(1),
        endTime: z.string().min(1),
        dimensions: z.array(z.object({ name: z.string().min(1), value: z.string() })).max(10).optional(),
      }),
      permissions: ["aws.cloudwatch.read"],
      scopes: [AWS_SCOPES.CLOUDWATCH_READ],
      handler: (input, ctx) => {
        const query: MetricQuery = {
          namespace: String(input.namespace),
          metricName: String(input.metricName),
          statistic: input.statistic as MetricQuery["statistic"],
          periodSeconds: Number(input.periodSeconds),
          startTime: String(input.startTime),
          endTime: String(input.endTime),
          ...(Array.isArray(input.dimensions)
            ? { dimensions: input.dimensions as MetricQuery["dimensions"] }
            : {}),
        };
        return service.getMetric(ctx.principal, sel(input), query);
      },
    },
    {
      ...read,
      id: "aws.route53.zones.list",
      name: "List Route 53 zones",
      description: "List Route 53 hosted zones. DNS records are not modified.",
      inputSchema: z.object(selector),
      permissions: ["aws.route53.read"],
      scopes: [AWS_SCOPES.ROUTE53_READ],
      handler: (input, ctx) => service.listZones(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.route53.zone.get",
      name: "Get Route 53 zone",
      description: "Get one hosted zone by id or unique name. Ambiguous names require input.",
      inputSchema: z.object({ ...selector, zone: z.string().min(1).max(255) }),
      permissions: ["aws.route53.read"],
      scopes: [AWS_SCOPES.ROUTE53_READ],
      handler: (input, ctx) => service.getZone(ctx.principal, sel(input), String(input.zone)),
    },
    {
      ...read,
      id: "aws.route53.records.list",
      name: "List Route 53 records",
      description: "List records in a resolved hosted zone. Record mutation is not available.",
      inputSchema: z.object({ ...selector, zone: z.string().min(1).max(255) }),
      permissions: ["aws.route53.read"],
      scopes: [AWS_SCOPES.ROUTE53_READ],
      handler: (input, ctx) => service.listRecords(ctx.principal, sel(input), String(input.zone)),
    },
    {
      ...read,
      id: "aws.cloudformation.stacks.list",
      name: "List CloudFormation stacks",
      description: "List CloudFormation stacks. Stack create, update, and delete are not available.",
      inputSchema: z.object(regional),
      permissions: ["aws.cloudformation.read"],
      scopes: [AWS_SCOPES.CLOUDFORMATION_READ],
      handler: (input, ctx) => service.listStacks(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "aws.cloudformation.stack.get",
      name: "Get CloudFormation stack",
      description: "Get stack status and output keys. Output values are omitted because they may contain secrets.",
      inputSchema: z.object({ ...regional, stack: z.string().min(1).max(255) }),
      permissions: ["aws.cloudformation.read"],
      scopes: [AWS_SCOPES.CLOUDFORMATION_READ],
      handler: (input, ctx) => service.getStack(ctx.principal, sel(input), String(input.stack)),
    },
    {
      ...read,
      id: "aws.health.summary",
      name: "AWS health summary",
      description: "Summarize bounded read-only signals: identity, EC2, ECS, ECR, S3, Route 53, and CloudFormation.",
      inputSchema: z.object(regional),
      permissions: ["aws.health.read"],
      scopes: [AWS_SCOPES.HEALTH_READ],
      handler: (input, ctx) => service.healthSummary(ctx.principal, sel(input)),
    },
  ];
  return tools;
}
