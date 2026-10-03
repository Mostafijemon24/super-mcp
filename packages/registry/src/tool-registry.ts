import { Errors } from "@super-mcp/core";
import { permissionsForRole, type Principal } from "@super-mcp/authorization";
import {
  ToolStatus,
  type ToolDefinition,
  type ToolFilter,
  type ToolSummary,
} from "./types.js";

/**
 * Dynamic Tool Registry (§30, §34–38, §72).
 *
 * The Master Agent/gateway NEVER hard-codes the tool list — it queries this
 * registry. Tools are versioned (§56); deprecated tools remain discoverable but
 * flagged (§57).
 */
export class ToolRegistry {
  // id -> version -> definition
  private readonly tools = new Map<string, Map<string, ToolDefinition>>();

  /** §34 — register a tool, validating its required metadata. */
  registerTool(def: ToolDefinition): void {
    validateDefinition(def);
    const byVersion = this.tools.get(def.id) ?? new Map<string, ToolDefinition>();
    if (byVersion.has(def.version)) {
      throw Errors.validation(`Tool ${def.id}@${def.version} is already registered`);
    }
    byVersion.set(def.version, def);
    this.tools.set(def.id, byVersion);
  }

  /** Resolve a tool by id (latest non-revoked version) or a specific version. */
  get(id: string, version?: string): ToolDefinition | undefined {
    const byVersion = this.tools.get(id);
    if (!byVersion) return undefined;
    if (version) return byVersion.get(version);
    const candidates = [...byVersion.values()]
      .filter((t) => t.status !== ToolStatus.REVOKED)
      .sort((a, b) => compareVersions(b.version, a.version));
    return candidates[0];
  }

  /** §36 — list tools with filtering, incl. permission-based hiding (§63). */
  list(filter: ToolFilter = {}): ToolSummary[] {
    return this.visibleDefinitions(filter).map(toSummary);
  }

  /** Same visibility rules as `list`, but returns full definitions (for MCP wiring). */
  visibleDefinitions(filter: ToolFilter = {}): ToolDefinition[] {
    const out: ToolDefinition[] = [];
    for (const byVersion of this.tools.values()) {
      const def = this.pickVisible(byVersion, filter);
      if (def) out.push(def);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** §38 — keyword search over name/description/category/capability. */
  searchTools(query: string, filter: ToolFilter = {}): ToolSummary[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.list(filter);
    return this.list(filter).filter((t) =>
      [t.id, t.name, t.description, t.category].some((f) => f.toLowerCase().includes(q)),
    );
  }

  /** §37 — discover tool ids relevant to a capability keyword. */
  discoverCapabilities(capability: string, filter: ToolFilter = {}): string[] {
    return this.searchTools(capability, filter).map((t) => t.id);
  }

  private pickVisible(
    byVersion: Map<string, ToolDefinition>,
    filter: ToolFilter,
  ): ToolDefinition | undefined {
    const def = this.get([...byVersion.values()][0]!.id);
    if (!def) return undefined;

    if (filter.status && def.status !== filter.status) return undefined;
    if (def.status === ToolStatus.DISABLED || def.status === ToolStatus.REVOKED) return undefined;
    if (def.status === ToolStatus.DEPRECATED && !filter.includeDeprecated) return undefined;
    if (filter.category && def.category !== filter.category) return undefined;
    if (filter.providerId && def.providerId !== filter.providerId) return undefined;
    if (filter.riskLevel && def.riskLevel !== filter.riskLevel) return undefined;
    if (filter.principal && !hasAllPermissions(filter.principal, def)) {
      // §63 — hide unauthorized tools rather than exposing then erroring.
      return undefined;
    }
    return def;
  }
}

function hasAllPermissions(principal: Principal, def: ToolDefinition): boolean {
  const held = permissionsForRole(principal.role);
  return def.permissions.every((p) => held.has(p));
}

function toSummary(def: ToolDefinition): ToolSummary {
  return {
    id: def.id,
    name: def.name,
    version: def.version,
    description: def.description,
    category: def.category,
    riskLevel: def.riskLevel,
    requiresApproval: def.requiresApproval,
    ...(def.requiresConnection ? { requiresConnection: def.requiresConnection } : {}),
    status: def.status,
    deprecated: def.status === ToolStatus.DEPRECATED,
  };
}

function validateDefinition(def: ToolDefinition): void {
  if (!def.id || !/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(def.id)) {
    throw Errors.validation(`Invalid tool id (expect dotted segments, e.g. 'website.repair'): ${def.id}`);
  }
  if (!def.name) throw Errors.validation(`Tool ${def.id} requires a name`);
  if (!def.version) throw Errors.validation(`Tool ${def.id} requires a version`);
  if (!def.description || def.description.length > 600) {
    throw Errors.validation(`Tool ${def.id} description must be present and concise (<=600 chars)`);
  }
  if (typeof def.handler !== "function") {
    throw Errors.validation(`Tool ${def.id} requires a handler implementation`);
  }
  // A mutating tool that cannot be verified should be an explicit, rare choice.
  if (def.riskLevel !== "READ" && !def.supportsVerification && !def.supportsRollback) {
    // Not fatal, but the definition must at least be honest about it.
  }
}

/** Compare dotted numeric semver-ish versions. Returns negative/0/positive. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
