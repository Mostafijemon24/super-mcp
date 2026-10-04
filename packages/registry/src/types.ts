import type { z } from "zod";
import type { Permission, Principal } from "@super-mcp/authorization";

/** §32 — tool categories. */
export const ToolCategory = {
  SYSTEM: "SYSTEM",
  WEBSITE: "WEBSITE",
  WORDPRESS: "WORDPRESS",
  SECURITY: "SECURITY",
  DESIGN: "DESIGN",
  SEO: "SEO",
  ADS: "ADS",
  MEDIA: "MEDIA",
  BROWSER: "BROWSER",
  GITHUB: "GITHUB",
  CLOUD: "CLOUD",
  ANALYTICS: "ANALYTICS",
  CONNECTOR: "CONNECTOR",
  MCP: "MCP",
  ADMIN: "ADMIN",
} as const;
export type ToolCategory = (typeof ToolCategory)[keyof typeof ToolCategory];

/** §40 — tool risk levels (distinct from core's MCP read/write annotations). */
export const ToolRiskLevel = {
  READ: "READ",
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
  CRITICAL: "CRITICAL",
} as const;
export type ToolRiskLevel = (typeof ToolRiskLevel)[keyof typeof ToolRiskLevel];

/** §33 — tool lifecycle status. */
export const ToolStatus = {
  REGISTERED: "REGISTERED",
  ACTIVE: "ACTIVE",
  DISABLED: "DISABLED",
  DEPRECATED: "DEPRECATED",
  REVOKED: "REVOKED",
} as const;
export type ToolStatus = (typeof ToolStatus)[keyof typeof ToolStatus];

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly backoffMs: number;
}

/** §47 — context passed to every tool execution. */
export interface ExecutionContext {
  readonly principal: Principal;
  readonly requestId: string;
  readonly executionId: string;
  readonly taskId?: string;
  /**
   * Set when a prior approval step granted a high-risk operation.
   * Binding fields pin the grant to one connection, target, and execution mode.
   */
  readonly approval?: {
    readonly approved: boolean;
    readonly approvedBy?: string;
    readonly approvalId?: string;
    readonly connectionId?: string;
    readonly operation?: string;
    readonly executionMode?: string;
    readonly target?: string;
    readonly currentVersion?: string;
    readonly targetVersion?: string;
    readonly origin?: string;
  };
  /** Opaque provider context resolved by the executor (e.g. access token). */
  readonly providerContext?: Record<string, unknown>;
}

export type ToolInput = Record<string, unknown>;

/**
 * §31 — ToolDefinition.
 *
 * Code-backed: the `handler` is real server code. The DB may control metadata /
 * availability (§74–75) but never supplies executable code.
 */
export interface ToolDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly category: ToolCategory;
  readonly providerId?: string;
  readonly inputSchema: z.AnyZodObject;
  readonly outputSchema?: z.ZodTypeAny;
  readonly riskLevel: ToolRiskLevel;
  readonly permissions: readonly Permission[];
  /** External provider OAuth scopes (distinct from internal permissions, §42). */
  readonly scopes?: readonly string[];
  /** Provider that must be connected for this tool to run (§64). */
  readonly requiresConnection?: string;
  readonly requiresApproval: boolean;
  readonly isIdempotent: boolean;
  readonly supportsRollback: boolean;
  readonly supportsVerification: boolean;
  readonly timeoutMs?: number;
  readonly retryPolicy?: RetryPolicy;
  readonly status: ToolStatus;
  readonly deprecation?: { readonly replacedBy?: string; readonly note?: string };
  readonly handler: (input: ToolInput, ctx: ExecutionContext) => Promise<unknown>;
  readonly verify?: (input: ToolInput, output: unknown, ctx: ExecutionContext) => Promise<boolean>;
  readonly rollback?: (input: ToolInput, ctx: ExecutionContext) => Promise<void>;
}

/** Concise, AI-facing summary (§39) — avoids dumping the whole definition. */
export interface ToolSummary {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly category: ToolCategory;
  readonly riskLevel: ToolRiskLevel;
  readonly requiresApproval: boolean;
  readonly requiresConnection?: string;
  readonly status: ToolStatus;
  readonly deprecated: boolean;
}

export interface ToolFilter {
  readonly category?: ToolCategory;
  readonly providerId?: string;
  readonly riskLevel?: ToolRiskLevel;
  readonly status?: ToolStatus;
  /** Only tools whose required permissions are all held by this principal. */
  readonly principal?: Principal;
  readonly includeDeprecated?: boolean;
}
