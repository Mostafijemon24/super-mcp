import { z } from "zod";
import {
  ToolCategory,
  ToolRiskLevel,
  ToolStatus,
  type ToolDefinition,
  type ToolInput,
} from "@super-mcp/registry";
import { CF_SCOPES, CLOUDFLARE_PROVIDER_ID } from "./scopes.js";
import type { CloudflareSelector, CloudflareService } from "./service.js";

const selector = {
  connectionId: z.string().min(1).optional(),
  accountId: z.string().min(1).max(64).optional(),
};

function sel(input: ToolInput): CloudflareSelector {
  return {
    ...(typeof input.connectionId === "string" ? { connectionId: input.connectionId } : {}),
    ...(typeof input.accountId === "string" ? { accountId: input.accountId } : {}),
  };
}

/** Read-only Cloudflare tools. DNS, TLS, Workers, and R2 are not mutated. */
export function createCloudflareTools(service: CloudflareService): ToolDefinition[] {
  const read = {
    category: ToolCategory.CLOUD,
    providerId: CLOUDFLARE_PROVIDER_ID,
    requiresConnection: CLOUDFLARE_PROVIDER_ID,
    status: ToolStatus.ACTIVE,
    version: "1.0.0",
    timeoutMs: 30_000,
    riskLevel: ToolRiskLevel.READ,
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
  } as const;

  const zone = z.string().min(1).max(253);
  return [
    {
      ...read,
      id: "cloudflare.connection.test",
      name: "Test Cloudflare connection",
      description: "Verify the API token is active. The token is not returned.",
      inputSchema: z.object(selector),
      permissions: ["cloudflare.connection.read"],
      scopes: [CF_SCOPES.CONNECTION_READ],
      handler: (input, ctx) => service.testConnection(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "cloudflare.accounts.list",
      name: "List Cloudflare accounts",
      description: "List Cloudflare accounts on this connection. Token secrets are not included.",
      inputSchema: z.object(selector),
      permissions: ["cloudflare.accounts.read"],
      scopes: [CF_SCOPES.ACCOUNTS_READ],
      handler: (input, ctx) => service.listAccounts(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "cloudflare.zones.list",
      name: "List Cloudflare zones",
      description: "List zones discovered for this connection. Ambiguous zones are not auto-selected.",
      inputSchema: z.object(selector),
      permissions: ["cloudflare.zones.read"],
      scopes: [CF_SCOPES.ZONES_READ],
      handler: (input, ctx) => service.listZones(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "cloudflare.zone.get",
      name: "Get Cloudflare zone",
      description: "Get one zone by id or unique name. Multiple matches require input.",
      inputSchema: z.object({ ...selector, zone }),
      permissions: ["cloudflare.zones.read"],
      scopes: [CF_SCOPES.ZONES_READ],
      handler: (input, ctx) => service.getZone(ctx.principal, sel(input), String(input.zone)),
    },
    {
      ...read,
      id: "cloudflare.dns.records.list",
      name: "List DNS records",
      description: "List DNS records for a resolved zone. DNS mutation is not available in this phase.",
      inputSchema: z.object({ ...selector, zone }),
      permissions: ["cloudflare.dns.read"],
      scopes: [CF_SCOPES.DNS_READ],
      handler: (input, ctx) => service.listDnsRecords(ctx.principal, sel(input), String(input.zone)),
    },
    {
      ...read,
      id: "cloudflare.workers.list",
      name: "List Workers",
      description: "List Worker script metadata. Script source is not downloaded or executed.",
      inputSchema: z.object(selector),
      permissions: ["cloudflare.workers.read"],
      scopes: [CF_SCOPES.WORKERS_READ],
      handler: (input, ctx) => service.listWorkers(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "cloudflare.worker.get",
      name: "Get Worker",
      description: "Get Worker metadata by name. Script source is not returned.",
      inputSchema: z.object({ ...selector, worker: z.string().min(1).max(64) }),
      permissions: ["cloudflare.workers.read"],
      scopes: [CF_SCOPES.WORKERS_READ],
      handler: (input, ctx) => service.getWorker(ctx.principal, sel(input), String(input.worker)),
    },
    {
      ...read,
      id: "cloudflare.r2.buckets.list",
      name: "List R2 buckets",
      description: "List R2 bucket metadata. Object contents are not returned.",
      inputSchema: z.object(selector),
      permissions: ["cloudflare.r2.read"],
      scopes: [CF_SCOPES.R2_READ],
      handler: (input, ctx) => service.listBuckets(ctx.principal, sel(input)),
    },
    {
      ...read,
      id: "cloudflare.r2.bucket.get",
      name: "Get R2 bucket",
      description: "Get one R2 bucket's metadata. Object download and delete are not available.",
      inputSchema: z.object({ ...selector, bucket: z.string().min(1).max(64) }),
      permissions: ["cloudflare.r2.read"],
      scopes: [CF_SCOPES.R2_READ],
      handler: (input, ctx) => service.getBucket(ctx.principal, sel(input), String(input.bucket)),
    },
    {
      ...read,
      id: "cloudflare.ssl.status",
      name: "Cloudflare SSL status",
      description: "Read SSL mode and certificate status for a zone. TLS settings are not modified.",
      inputSchema: z.object({ ...selector, zone }),
      permissions: ["cloudflare.ssl.read"],
      scopes: [CF_SCOPES.SSL_READ],
      handler: (input, ctx) => service.sslStatus(ctx.principal, sel(input), String(input.zone)),
    },
    {
      ...read,
      id: "cloudflare.health.summary",
      name: "Cloudflare health summary",
      description: "Summarize token status plus the connected account and zone inventory. No arbitrary diagnostics.",
      inputSchema: z.object(selector),
      permissions: ["cloudflare.health.read"],
      scopes: [CF_SCOPES.HEALTH_READ],
      handler: (input, ctx) => service.healthSummary(ctx.principal, sel(input)),
    },
  ];
}
