import { Errors, PolicyDecision } from "@super-mcp/core";
import { AuthorizationService } from "@super-mcp/authorization";
import type { ProviderRegistry } from "./provider-registry.js";
import type { ToolRegistry } from "./tool-registry.js";
import {
  AllowAllOrgPolicyProvider,
  DefaultPolicyEngine,
  type OrgPolicyProvider,
  type PolicyEngine,
} from "./policy.js";
import { ToolStatus, type ExecutionContext, type ToolInput } from "./types.js";

/** §64 — resolves whether a provider is connected for an org and with what scopes. */
export interface ConnectionChecker {
  check(
    organizationId: string,
    providerId: string,
  ): Promise<{ connected: boolean; scopes: readonly string[] }>;
}

/** §69 — audit sink for tool executions. Implemented by the DB layer in the gateway. */
export interface AuditEntry {
  readonly organizationId: string;
  readonly actorUserId: string;
  readonly toolId: string;
  readonly toolVersion: string;
  readonly providerId?: string;
  readonly riskLevel: string;
  readonly decision: string;
  readonly result: "SUCCESS" | "FAILURE";
  readonly durationMs: number;
  readonly requestId: string;
  readonly error?: string;
}

export interface Auditor {
  record(entry: AuditEntry): Promise<void>;
}

/** §70 — execution metrics sink. */
export interface MetricsSink {
  record(metric: {
    toolId: string;
    success: boolean;
    durationMs: number;
    providerId?: string;
  }): void;
}

export interface ToolExecutorDeps {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
  readonly authz?: AuthorizationService;
  readonly connections?: ConnectionChecker;
  readonly orgPolicy?: OrgPolicyProvider;
  readonly policy?: PolicyEngine;
  readonly auditor?: Auditor;
  readonly metrics?: MetricsSink;
}

export interface ExecuteResult {
  readonly output: unknown;
  readonly executionId: string;
  readonly durationMs: number;
  readonly toolId: string;
  readonly toolVersion: string;
}

/**
 * ToolExecutor (§47–50). The ONLY path from intent to provider. The pipeline
 * (§49) is: RESOLVE → STATUS → AUTHORIZE → VALIDATE INPUT → POLICY → CONNECTION →
 * SCOPE → PROVIDER → APPROVAL → EXECUTE → VALIDATE OUTPUT → VERIFY → AUDIT.
 *
 * No component may invoke a tool handler directly, bypassing this (§50, RULE 3/4).
 */
export class ToolExecutor {
  private readonly authz: AuthorizationService;
  private readonly orgPolicy: OrgPolicyProvider;
  private readonly policy: PolicyEngine;

  constructor(private readonly deps: ToolExecutorDeps) {
    this.authz = deps.authz ?? new AuthorizationService();
    this.orgPolicy = deps.orgPolicy ?? new AllowAllOrgPolicyProvider();
    this.policy = deps.policy ?? new DefaultPolicyEngine();
  }

  async execute(
    toolId: string,
    rawInput: ToolInput,
    ctx: ExecutionContext,
  ): Promise<ExecuteResult> {
    const start = Date.now();

    // 1. RESOLVE
    const tool = this.deps.registry.get(toolId);
    if (!tool) {
      throw Errors.capabilityNotSupported(`No tool registered for '${toolId}'`);
    }

    // 2. STATUS
    if (tool.status === ToolStatus.DISABLED) {
      throw Errors.capabilityNotSupported(`Tool '${toolId}' is disabled`);
    }
    if (tool.status === ToolStatus.REVOKED) {
      throw Errors.unauthorized(`Tool '${toolId}' is revoked`);
    }

    try {
      // 3. AUTHORIZE (internal permissions)
      this.authz.requireAll(ctx.principal, tool.permissions);

      // 4. VALIDATE INPUT
      const parsed = tool.inputSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw Errors.validation(`Invalid input for '${toolId}'`, {
          issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
        });
      }
      const input = parsed.data as ToolInput;

      // 5. POLICY (org allow/deny + approval gate)
      const orgPolicy = await this.orgPolicy.getPolicy(ctx.principal.organizationId);
      const decision = this.policy.evaluate({ tool, principal: ctx.principal, orgPolicy, context: ctx });
      if (decision === PolicyDecision.DENY) {
        throw Errors.unauthorized(`Organization policy denies tool '${toolId}'`);
      }

      // 6. CONNECTION + 7. SCOPE
      if (tool.requiresConnection) {
        const checker = this.deps.connections;
        if (!checker) {
          throw Errors.connectionRequired(tool.requiresConnection);
        }
        const conn = await checker.check(ctx.principal.organizationId, tool.requiresConnection);
        if (!conn.connected) {
          throw Errors.connectionRequired(tool.requiresConnection);
        }
        if (tool.scopes && tool.scopes.length > 0) {
          const have = new Set(conn.scopes);
          const missing = tool.scopes.filter((s) => !have.has(s));
          if (missing.length > 0) throw Errors.scopeRequired(missing);
        }
      }

      // 8. PROVIDER availability
      if (tool.providerId) {
        const status = await this.deps.providers.health(tool.providerId);
        if (!this.deps.providers.isUsable(tool.providerId)) {
          throw Errors.providerUnavailable(
            `Provider '${tool.providerId}' is ${status}`,
            { details: { providerId: tool.providerId, status } },
          );
        }
      }

      // 9. APPROVAL
      if (decision === PolicyDecision.REQUIRE_APPROVAL) {
        throw Errors.approvalRequired(`Tool '${toolId}' requires approval before execution`, {
          toolId,
          riskLevel: tool.riskLevel,
        });
      }

      // 10. EXECUTE (with timeout)
      const output = await withTimeout(tool.handler(input, ctx), tool.timeoutMs);

      // 11. VALIDATE OUTPUT
      if (tool.outputSchema) {
        const outParsed = tool.outputSchema.safeParse(output);
        if (!outParsed.success) {
          throw Errors.verificationFailed(`Tool '${toolId}' produced invalid output`);
        }
      }

      // 12. VERIFY (real external-state check where supported)
      if (tool.supportsVerification && tool.verify) {
        const verified = await tool.verify(input, output, ctx);
        if (!verified) {
          throw Errors.verificationFailed(`Tool '${toolId}' post-execution verification failed`);
        }
      }

      const durationMs = Date.now() - start;
      await this.audit(tool, ctx, decision, "SUCCESS", durationMs);
      this.deps.metrics?.record({
        toolId,
        success: true,
        durationMs,
        ...(tool.providerId ? { providerId: tool.providerId } : {}),
      });

      return { output, executionId: ctx.executionId, durationMs, toolId, toolVersion: tool.version };
    } catch (e) {
      const durationMs = Date.now() - start;
      await this.audit(
        tool,
        ctx,
        "ERROR",
        "FAILURE",
        durationMs,
        e instanceof Error ? e.message : String(e),
      );
      this.deps.metrics?.record({
        toolId,
        success: false,
        durationMs,
        ...(tool.providerId ? { providerId: tool.providerId } : {}),
      });
      throw e;
    }
  }

  private async audit(
    tool: { id: string; version: string; providerId?: string; riskLevel: string },
    ctx: ExecutionContext,
    decision: string,
    result: "SUCCESS" | "FAILURE",
    durationMs: number,
    error?: string,
  ): Promise<void> {
    if (!this.deps.auditor) return;
    await this.deps.auditor
      .record({
        organizationId: ctx.principal.organizationId,
        actorUserId: ctx.principal.userId,
        toolId: tool.id,
        toolVersion: tool.version,
        ...(tool.providerId ? { providerId: tool.providerId } : {}),
        riskLevel: tool.riskLevel,
        decision,
        result,
        durationMs,
        requestId: ctx.requestId,
        ...(error ? { error } : {}),
      })
      .catch(() => undefined); // auditing must never crash execution
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs?: number): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Errors.internal(`Tool execution timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}
