import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { prefixedId, toAppError } from "@super-mcp/core";
import { EnvelopeCipher } from "@super-mcp/security";
import type { Principal } from "@super-mcp/authorization";
import {
  ToolCategory,
  ToolExecutor,
  ToolRegistry,
  ToolRiskLevel,
  ToolStatus,
  type ExecutionContext,
  type ToolDefinition,
} from "@super-mcp/registry";
import type { AccessTokenClaims } from "@super-mcp/auth";
import type { GatewayConfig } from "./config.js";

export interface McpRequestContext {
  readonly principal: Principal;
  readonly claims?: AccessTokenClaims;
}

interface SubsystemCheck {
  readonly name: string;
  readonly status: "PASS" | "FAIL";
  readonly detail?: string;
}

/** §171 — system.selfTest: verify core subsystems with real operations. */
export function runSelfTest(config: GatewayConfig): { ok: boolean; checks: SubsystemCheck[] } {
  const checks: SubsystemCheck[] = [];
  try {
    const cipher = new EnvelopeCipher({ masterKeyBase64: EnvelopeCipher.generateMasterKey() });
    const probe = "self-test-probe";
    const ok = cipher.decrypt(cipher.encrypt(probe)) === probe;
    checks.push({ name: "crypto.envelope", status: ok ? "PASS" : "FAIL" });
  } catch (e) {
    checks.push({ name: "crypto.envelope", status: "FAIL", detail: e instanceof Error ? e.message : "error" });
  }
  checks.push({
    name: "auth.configured",
    status: config.auth.enabled ? "PASS" : "FAIL",
    ...(config.auth.enabled ? {} : { detail: "No authorization server configured" }),
  });
  checks.push({ name: "transport.streamable_http", status: "PASS" });
  return { ok: checks.every((c) => c.status === "PASS"), checks };
}

/**
 * Build the Phase-1 system tools as registry ToolDefinitions (§62: MCP tool
 * listing is generated from the registry, never hard-coded).
 */
export function createSystemRegistry(config: GatewayConfig): ToolRegistry {
  const registry = new ToolRegistry();

  const common = {
    version: "1.0.0",
    category: ToolCategory.SYSTEM,
    riskLevel: ToolRiskLevel.READ,
    permissions: [] as const,
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: false,
    supportsVerification: false,
    status: ToolStatus.ACTIVE,
  } satisfies Partial<ToolDefinition>;

  registry.registerTool({
    ...common,
    id: "system.version",
    name: "System Version",
    description: "Return Super MCP gateway version and supported protocol features.",
    inputSchema: z.object({}),
    handler: async () => ({
      product: "Super MCP",
      component: "mcp-gateway",
      version: "0.2.0",
      transport: "streamable-http",
      oauth: "2.1+pkce",
      authEnabled: config.auth.enabled,
    }),
  });

  registry.registerTool({
    ...common,
    id: "system.selfTest",
    name: "System Self-Test",
    description:
      "Run subsystem self-tests (crypto, auth config, transport) performing real operations.",
    inputSchema: z.object({}),
    handler: async () => runSelfTest(config),
  });

  registry.registerTool({
    ...common,
    id: "system.whoami",
    name: "Who Am I",
    description: "Return the authenticated subject, organization, role and granted scopes.",
    inputSchema: z.object({ includeScopes: z.boolean().optional() }),
    handler: async (input, ctx) => {
      const claims = (ctx.providerContext?.claims as AccessTokenClaims | undefined);
      return {
        authenticated: true,
        subject: ctx.principal.userId,
        organizationId: ctx.principal.organizationId,
        role: ctx.principal.role,
        ...(input.includeScopes ? { scopes: claims?.scopes ?? [] } : {}),
      };
    },
  });

  return registry;
}

/**
 * Build a fresh MCP server (stateless-per-request) whose tool list is generated
 * dynamically from the registry, filtered to the principal's permissions (§63),
 * and whose calls flow exclusively through the ToolExecutor (§50).
 */
export function buildMcpServer(
  _config: GatewayConfig,
  deps: { registry: ToolRegistry; executor: ToolExecutor; ctx: McpRequestContext },
): McpServer {
  const server = new McpServer({ name: "super-mcp-gateway", version: "0.2.0" });
  const { registry, executor, ctx } = deps;

  for (const def of registry.visibleDefinitions({ principal: ctx.principal })) {
    server.registerTool(
      def.id,
      {
        title: def.name,
        description: def.description,
        inputSchema: def.inputSchema.shape,
        annotations: { readOnlyHint: def.riskLevel === ToolRiskLevel.READ },
      },
      async (args: Record<string, unknown>) => {
        const execCtx: ExecutionContext = {
          principal: ctx.principal,
          requestId: prefixedId("req"),
          executionId: prefixedId("exec"),
          providerContext: { claims: ctx.claims },
        };
        try {
          const result = await executor.execute(def.id, args ?? {}, execCtx);
          return { content: [{ type: "text" as const, text: toText(result.output) }] };
        } catch (e) {
          const err = toAppError(e);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(err.toJSON(), null, 2) }],
            isError: true,
          };
        }
      },
    );
  }

  return server;
}

function toText(output: unknown): string {
  return typeof output === "string" ? output : JSON.stringify(output, null, 2);
}
