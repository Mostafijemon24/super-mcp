import { z } from "zod";
import { Errors } from "@super-mcp/core";
import { ToolCategory, ToolRiskLevel, ToolStatus, type ToolDefinition } from "@super-mcp/registry";
import { AWS_PROVIDER_ID, AWS_SCOPES } from "@super-mcp/aws";
import type { DeploymentApproval, DeploymentEnvironment, RollbackApproval } from "./types.js";
import type { CreateBindingInput, DeploymentService, ExecuteInput, PlanInput, RollbackInput } from "./service.js";

const sha = z.string().regex(/^[0-9a-f]{40}$/u);
const name = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/u);
const approvalSchema = z
  .object({
    bindingId: z.string().uuid(),
    commitSha: sha,
    workflowRunId: z.number().int().positive().optional(),
    awsAccountId: z.string().regex(/^\d{12}$/u),
    awsRegion: z.string().min(1).max(32),
    ecsClusterArn: z.string().startsWith("arn:"),
    ecsServiceArn: z.string().startsWith("arn:"),
    currentTaskDefinitionArn: z.string().startsWith("arn:"),
    targetTaskDefinitionArn: z.string().startsWith("arn:"),
    targetImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    environment: z.enum(["staging", "production"]),
    risk: z.literal("HIGH"),
  })
  .strict();

const planSchema = z
  .object({
    bindingId: z.string().uuid(),
    commitSha: sha,
    taskDefinitionArn: z.string().startsWith("arn:"),
    workflowRunId: z.number().int().positive().optional(),
  })
  .strict();

const executeSchema = planSchema.extend({ approval: approvalSchema }).strict();

const rollbackApprovalSchema = z
  .object({
    failedDeploymentId: z.string().uuid(),
    rollbackTargetDeploymentId: z.string().uuid(),
    bindingId: z.string().uuid(),
    currentTaskDefinitionArn: z.string().startsWith("arn:"),
    rollbackTaskDefinitionArn: z.string().startsWith("arn:"),
    currentImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    rollbackImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
    awsAccountId: z.string().regex(/^\d{12}$/u),
    awsRegion: z.string().min(1).max(32),
    ecsClusterArn: z.string().startsWith("arn:"),
    ecsServiceArn: z.string().startsWith("arn:"),
    environment: z.enum(["staging", "production"]),
    risk: z.literal("HIGH"),
  })
  .strict();

const callerTarget = {
  taskDefinitionArn: z.string().optional(),
  accountId: z.string().optional(),
  roleArn: z.string().optional(),
  region: z.string().optional(),
  cluster: z.string().optional(),
  service: z.string().optional(),
  healthUrl: z.string().optional(),
  healthEndpoint: z.string().optional(),
};

const rollbackPlanSchema = z
  .object({
    deploymentId: z.string().uuid(),
    rollbackTargetDeploymentId: z.string().uuid().optional(),
    ...callerTarget,
  })
  .strict();

const rollbackExecuteSchema = rollbackPlanSchema.extend({ approval: rollbackApprovalSchema }).strict();

/**
 * Deployment tools. The destination is a binding id. There is no generic
 * deploy, cloud, or ECS request tool.
 */
export function createDeploymentTools(service: DeploymentService): ToolDefinition[] {
  const cloud = {
    category: ToolCategory.CLOUD,
    providerId: AWS_PROVIDER_ID,
    requiresConnection: AWS_PROVIDER_ID,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    supportsRollback: false,
  } as const;

  return [
    {
      ...cloud,
      id: "deployment.binding.create",
      name: "Create a deployment binding",
      description: "Bind one GitHub repository to one AWS ECS service. The binding is the only deploy destination.",
      inputSchema: z
        .object({
          name,
          environment: z.enum(["staging", "production"]),
          githubConnectionId: z.string().uuid(),
          repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u),
          awsConnectionId: z.string().uuid(),
          region: z.string().min(1).max(32),
          cluster: z.string().min(1).max(2048),
          service: z.string().min(1).max(2048),
          ecrRepository: z.string().min(1).max(2048),
          taskDefinitionFamily: z.string().regex(/^[A-Za-z0-9_-]{1,255}$/u),
          containerName: z.string().regex(/^[A-Za-z0-9_-]{1,255}$/u),
        })
        .strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["deployment.binding.create"],
      scopes: [AWS_SCOPES.ECS_READ, AWS_SCOPES.ECR_READ],
      requiresApproval: false,
      isIdempotent: false,
      supportsVerification: false,
      timeoutMs: 30_000,
      handler: (input, ctx) => service.createBinding(ctx.principal, input as unknown as CreateBindingInput),
    },
    {
      id: "deployment.binding.get",
      name: "Get a deployment binding",
      description: "Read one deployment binding in the current organization.",
      category: ToolCategory.CLOUD,
      version: "1.0.0",
      inputSchema: z.object({ bindingId: z.string().uuid() }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.binding.read"],
      requiresApproval: false,
      isIdempotent: true,
      supportsRollback: false,
      supportsVerification: false,
      status: ToolStatus.ACTIVE,
      timeoutMs: 10_000,
      handler: async (input, ctx) => service.getBinding(ctx.principal, String(input.bindingId)),
    },
    {
      id: "deployment.binding.list",
      name: "List deployment bindings",
      description: "List deployment bindings in the current organization.",
      category: ToolCategory.CLOUD,
      version: "1.0.0",
      inputSchema: z.object({}).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.binding.read"],
      requiresApproval: false,
      isIdempotent: true,
      supportsRollback: false,
      supportsVerification: false,
      status: ToolStatus.ACTIVE,
      timeoutMs: 10_000,
      handler: (_input, ctx) => service.listBindings(ctx.principal),
    },
    {
      id: "deployment.binding.update",
      name: "Rename a deployment binding",
      description: "Rename a binding. Account, region, repository, and ECS targets stay immutable.",
      category: ToolCategory.CLOUD,
      version: "1.0.0",
      inputSchema: z.object({ bindingId: z.string().uuid(), name }).strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["deployment.binding.update"],
      requiresApproval: false,
      isIdempotent: true,
      supportsRollback: false,
      supportsVerification: false,
      status: ToolStatus.ACTIVE,
      timeoutMs: 10_000,
      handler: (input, ctx) => service.renameBinding(ctx.principal, String(input.bindingId), String(input.name)),
    },
    {
      id: "deployment.binding.disable",
      name: "Disable a deployment binding",
      description: "Disable a binding so it can no longer be deployed.",
      category: ToolCategory.CLOUD,
      version: "1.0.0",
      inputSchema: z.object({ bindingId: z.string().uuid() }).strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["deployment.binding.update"],
      requiresApproval: false,
      isIdempotent: true,
      supportsRollback: false,
      supportsVerification: false,
      status: ToolStatus.ACTIVE,
      timeoutMs: 10_000,
      handler: (input, ctx) => service.disableBinding(ctx.principal, String(input.bindingId)),
    },
    {
      ...cloud,
      id: "deployment.plan",
      name: "Plan an ECS deployment",
      description: "Read-only plan for one binding, one commit, and one task definition. Does not change ECS.",
      inputSchema: planSchema,
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.plan"],
      scopes: [AWS_SCOPES.ECS_READ, AWS_SCOPES.ECR_READ],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 30_000,
      handler: (input, ctx) => service.plan(ctx.principal, input as unknown as PlanInput),
    },
    {
      ...cloud,
      id: "deployment.execute",
      name: "Deploy an ECS task definition",
      description:
        "Update one bound ECS service to an approved task definition. Success is DEPLOYED only after an independent ECS read.",
      inputSchema: executeSchema,
      riskLevel: ToolRiskLevel.HIGH,
      permissions: ["deployment.execute"],
      scopes: [AWS_SCOPES.ECS_READ, AWS_SCOPES.ECR_READ],
      requiresApproval: true,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 90_000,
      handler: (input, ctx) =>
        service.execute(ctx.principal, input as unknown as ExecuteInput, ctx.approval?.approvedBy),
    },
    {
      ...cloud,
      id: "deployment.verify",
      name: "Verify a deployment",
      description: "Independently read the bound ECS service and compare it to the recorded target.",
      inputSchema: z.object({ deploymentId: z.string().uuid() }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.plan"],
      scopes: [AWS_SCOPES.ECS_READ],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 30_000,
      handler: (input, ctx) => service.verify(ctx.principal, String(input.deploymentId)),
    },
    {
      ...cloud,
      id: "deployment.mutation.verify",
      name: "Verify a deployment mutation",
      description: "Re-read ECS after a mutation. A service that is not on the recorded task definition fails verification.",
      inputSchema: z.object({ deploymentId: z.string().uuid() }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.plan"],
      scopes: [AWS_SCOPES.ECS_READ],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 30_000,
      handler: (input, ctx) => service.verify(ctx.principal, String(input.deploymentId)),
    },
    {
      ...cloud,
      id: "deployment.health",
      name: "Read deployment health",
      description: "Read the stored health of one deployment. The destination is the deployment id.",
      inputSchema: z.object({ deploymentId: z.string().uuid(), healthUrl: z.string().optional() }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.plan"],
      scopes: [AWS_SCOPES.ECS_READ],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 15_000,
      handler: (input, ctx) => {
        if (input.healthUrl !== undefined) {
          throw Errors.blocked("Deployment health does not accept a caller-supplied URL");
        }
        return service.health(ctx.principal, String(input.deploymentId));
      },
    },
    {
      ...cloud,
      id: "deployment.health.refresh",
      name: "Refresh deployment health",
      description: "Re-read the bound ECS service and persist health evidence. Does not change the service.",
      inputSchema: z.object({ deploymentId: z.string().uuid() }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.plan"],
      scopes: [AWS_SCOPES.ECS_READ],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 30_000,
      handler: (input, ctx) => service.refreshHealth(ctx.principal, String(input.deploymentId)),
    },
    {
      ...cloud,
      id: "deployment.rollback.plan",
      name: "Plan a rollback",
      description: "Choose the most recent verified-good deployment for one failed deployment. Does not change ECS.",
      inputSchema: rollbackPlanSchema,
      riskLevel: ToolRiskLevel.READ,
      permissions: ["deployment.plan"],
      scopes: [AWS_SCOPES.ECS_READ, AWS_SCOPES.ECR_READ],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 30_000,
      handler: (input, ctx) => service.rollbackPlan(ctx.principal, input as unknown as RollbackInput),
    },
    {
      ...cloud,
      id: "deployment.rollback.execute",
      name: "Roll back to a verified deployment",
      description: "Update the bound ECS service to the task definition of a verified-good deployment. Success is ROLLED_BACK only after an independent ECS read.",
      inputSchema: rollbackExecuteSchema,
      riskLevel: ToolRiskLevel.HIGH,
      permissions: ["deployment.rollback"],
      scopes: [AWS_SCOPES.ECS_READ, AWS_SCOPES.ECR_READ],
      requiresApproval: true,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 90_000,
      handler: (input, ctx) =>
        service.rollback(ctx.principal, input as unknown as RollbackInput, ctx.approval?.approvedBy),
    },
    {
      id: "deployment.candidate.invalidate",
      name: "Invalidate a verified deployment",
      description: "Mark a verified-good deployment so it can no longer be a rollback target. Does not change ECS.",
      category: ToolCategory.CLOUD,
      version: "1.0.0",
      inputSchema: z.object({ deploymentId: z.string().uuid(), reason: z.string().min(1).max(200) }).strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["deployment.rollback"],
      requiresApproval: false,
      isIdempotent: true,
      supportsRollback: false,
      supportsVerification: false,
      status: ToolStatus.ACTIVE,
      timeoutMs: 10_000,
      handler: (input, ctx) => service.invalidateCandidate(ctx.principal, String(input.deploymentId), String(input.reason)),
    },
  ];
}

export type { DeploymentApproval, DeploymentEnvironment, RollbackApproval };
