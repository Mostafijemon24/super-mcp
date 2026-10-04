import { z } from "zod";
import { ToolCategory, ToolRiskLevel, ToolStatus, type ToolDefinition } from "@super-mcp/registry";
import type { MediaService } from "./service.js";

const connectionId = z.string().min(1).max(80);
const artifactId = z.string().min(1).max(80);

/**
 * Typed media tools. There is no raw provider request, URL download, or shell tool.
 */
export function createMediaTools(service: MediaService): ToolDefinition[] {
  const common = {
    category: ToolCategory.MEDIA,
    providerId: "media",
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    supportsRollback: false,
    requiresConnection: undefined,
  } as const;

  return [
    {
      ...common,
      id: "media.image.generate",
      name: "Generate an image",
      description: "Generate an image through a registered media provider. The result is a verified stored artifact, or an async job when the provider has not finished.",
      inputSchema: z.object({
        connectionId,
        prompt: z.string().min(1).max(2_000),
        model: z.string().min(1).max(80),
        size: z.string().min(3).max(20),
        quality: z.string().min(1).max(20).optional(),
        format: z.enum(["png", "jpeg", "webp"]).optional(),
        background: z.string().min(1).max(20).optional(),
        outputCount: z.number().int().min(1).max(8).optional(),
        idempotencyKey: z.string().min(1).max(80).optional(),
      }).strict(),
      riskLevel: ToolRiskLevel.MEDIUM,
      permissions: ["media.generate"],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      timeoutMs: 60_000,
      handler: async (input, ctx) => service.generate(ctx.principal, input, ctx.approval),
    },
    {
      ...common,
      id: "media.image.transform",
      name: "Transform an image",
      description: "Resize, crop, convert, or recompress a tenant-owned image. The original artifact is left unchanged.",
      inputSchema: z.object({
        artifactId,
        operation: z.enum(["resize", "crop", "format", "quality"]),
        width: z.number().int().positive().max(8192).optional(),
        height: z.number().int().positive().max(8192).optional(),
        left: z.number().int().min(0).optional(),
        top: z.number().int().min(0).optional(),
        format: z.enum(["png", "jpeg", "webp"]).optional(),
        quality: z.number().int().min(1).max(100).optional(),
      }).strict(),
      riskLevel: ToolRiskLevel.LOW,
      permissions: ["media.transform"],
      requiresApproval: false,
      isIdempotent: false,
      supportsVerification: false,
      timeoutMs: 30_000,
      handler: async (input, ctx) => service.transform(ctx.principal, input),
    },
    {
      ...common,
      id: "media.job.status",
      name: "Read a media job",
      description: "Read media job state for the caller's organization. Provider secrets are not included.",
      inputSchema: z.object({ jobId: z.string().min(1).max(80) }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["media.read"],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      handler: async (input, ctx) => service.status(ctx.principal, String(input.jobId)),
    },
    {
      ...common,
      id: "media.job.cancel",
      name: "Cancel a media job",
      description: "Cancel a media job when the selected provider supports cancellation. Cancellation is not invented.",
      inputSchema: z.object({ jobId: z.string().min(1).max(80) }).strict(),
      riskLevel: ToolRiskLevel.LOW,
      permissions: ["media.generate"],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      handler: async (input, ctx) => service.cancel(ctx.principal, String(input.jobId)),
    },
    {
      ...common,
      id: "media.artifact.inspect",
      name: "Inspect a media artifact",
      description: "Read verified image metadata. Storage credentials and provider payloads are not returned.",
      inputSchema: z.object({ artifactId }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["media.artifact.read"],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      handler: async (input, ctx) => service.inspect(ctx.principal, String(input.artifactId)),
    },
    {
      ...common,
      id: "media.artifact.get",
      name: "Get a media artifact",
      description: "Resolve a tenant-owned artifact by id. Arbitrary URLs are not accepted.",
      inputSchema: z.object({ artifactId }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["media.artifact.read"],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      handler: async (input, ctx) => service.getArtifact(ctx.principal, String(input.artifactId)),
    },
    {
      ...common,
      id: "media.artifact.verify",
      name: "Verify a media artifact",
      description: "Recompute the stored image checksum. Verification does not regenerate or replace the artifact.",
      inputSchema: z.object({ artifactId }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["media.artifact.read"],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: true,
      handler: async (input, ctx) => service.verify(ctx.principal, String(input.artifactId)),
      verify: async (input, output, ctx) => {
        const again = await service.verify(ctx.principal, String(input.artifactId));
        return again.checksum === (output as { checksum?: string }).checksum;
      },
    },
    {
      ...common,
      id: "media.provider.connection.test",
      name: "Test a media provider connection",
      description: "Check media provider credentials and availability without generating a billable image.",
      inputSchema: z.object({ connectionId }).strict(),
      riskLevel: ToolRiskLevel.READ,
      permissions: ["media.provider.manage"],
      requiresApproval: false,
      isIdempotent: true,
      supportsVerification: false,
      handler: async (input, ctx) => service.connectionTest(ctx.principal, input.connectionId),
    },
  ];
}

export const mediaProvider = {
  id: "media",
  name: "Media",
  version: "1.0.0",
  category: "MEDIA",
  capabilities: ["media.image.generate", "media.image.transform"],
  documentation: "docs/MEDIA_ARCHITECTURE.md",
} as const;
