import { createHash } from "node:crypto";
import type { Permission, Principal } from "@super-mcp/authorization";
import { AuthorizationService } from "@super-mcp/authorization";
import type { ProviderRegistry, ToolRegistry } from "@super-mcp/registry";
import type { CapabilityAnnotation, CapabilityNode, CapabilitySource } from "./types.js";

const DENIED = /(^|\.)(shell|exec|sql)(\.|$)|database\.query|get_api_key|http\.fetch|shell\.exec/iu;

export interface CapabilityGraph {
  readonly nodes: readonly CapabilityNode[];
  refreshedAt: string;
}

export function buildCapabilityGraph(input: {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
  readonly principal: Principal;
  readonly annotations: Record<string, CapabilityAnnotation>;
  readonly authz?: AuthorizationService;
  readonly permit?: (permissions: readonly string[]) => boolean;
  readonly now?: string;
}): CapabilityGraph {
  const authz = input.authz ?? new AuthorizationService();
  const authorized = new Set(input.registry.visibleDefinitions({ principal: input.principal }).map((tool) => tool.id));
  const tools = input.registry.visibleDefinitions({});
  const nodes = tools
    .filter((tool) => !tool.id.startsWith("planner."))
    .map((tool): CapabilityNode => {
      const note = input.annotations[tool.id] ?? {};
      const source = note.source ?? sourceFor(tool.id, tool.category, tool.providerId);
      const schemaHash = note.schemaHash ?? createHash("sha256").update(`${tool.id}@${tool.version}`).digest("hex");
      const denied = note.blocked === true || DENIED.test(tool.id);
      const permitted = input.permit ? input.permit(tool.permissions) : authorized.has(tool.id) && holds(authz, input.principal, tool.permissions);
      const providerId = tool.providerId;
      const providerDown = providerId !== undefined && !input.providers.isUsable(providerId);
      let availability: CapabilityNode["availability"] = "AVAILABLE";
      if (denied) availability = "BLOCKED";
      else if (note.stale) availability = "STALE";
      else if (providerDown) availability = "UNAVAILABLE";
      else if (!permitted) availability = "UNAUTHORIZED";
      const costMinor = note.costMinor === "UNKNOWN" ? null : note.costMinor ?? (tool.category === "MEDIA" ? null : 0);
      const mutation = tool.riskLevel === "HIGH" || tool.riskLevel === "CRITICAL" || tool.riskLevel === "MEDIUM" || tool.requiresApproval;
      return {
        capabilityId: tool.id,
        version: tool.version,
        source,
        ...(tool.providerId ? { provider: tool.providerId } : {}),
        category: tool.category,
        permissions: tool.permissions,
        risk: tool.riskLevel,
        approvalRequired: tool.requiresApproval || tool.riskLevel === "HIGH" || tool.riskLevel === "CRITICAL",
        verification: tool.supportsVerification ? "PROVIDER_VERIFICATION" : mutation ? "UNAVAILABLE" : "NOT_REQUIRED",
        idempotent: tool.isIdempotent,
        tenantScoped: true,
        costMinor,
        availability,
        purpose: note.purpose ?? tool.id,
        schemaHash,
        ...(note.federationServerId ? { federationServerId: note.federationServerId } : {}),
        ...(note.protocolEra ? { protocolEra: note.protocolEra } : {}),
        ...(note.trust ? { trust: note.trust } : source === "EXTERNAL_MCP" ? { trust: "UNTRUSTED" } : {}),
        ...(note.resourceKey ? { resourceKey: note.resourceKey } : {}),
        mutation,
        selectable: availability === "AVAILABLE",
        ...(note.untrustedDescription ? { untrustedDescription: note.untrustedDescription } : {}),
      };
    })
    .sort((a, b) => a.capabilityId.localeCompare(b.capabilityId));
  return { nodes, refreshedAt: input.now ?? new Date().toISOString() };
}

export function resolvePurpose(
  nodes: readonly CapabilityNode[],
  purpose: string,
  allowBrowserFallback: boolean,
  allowEquivalentFallback = false,
): { node?: CapabilityNode; blockedAuth: boolean } {
  const related = nodes.filter((node) => node.purpose === purpose || node.capabilityId === purpose);
  const native = related.find((node) => node.source !== "EXTERNAL_MCP" && node.source !== "BROWSER");
  if (native && native.availability === "UNAUTHORIZED") return { blockedAuth: true };
  const ranked = related.filter((node) => node.selectable).sort(compareNodes);
  const best = ranked[0];
  if (!best) return { blockedAuth: false };
  if (best.source === "BROWSER" && native) return { blockedAuth: native.availability === "UNAUTHORIZED" };
  if (best.source === "BROWSER" && !allowBrowserFallback) return { blockedAuth: false };
  if (best.source === "EXTERNAL_MCP" && native && !native.selectable && !allowEquivalentFallback) return { blockedAuth: false };
  if (native?.selectable && best.source === "EXTERNAL_MCP") return { node: native, blockedAuth: false };
  return { node: best, blockedAuth: false };
}

function compareNodes(a: CapabilityNode, b: CapabilityNode): number {
  const score = rank(b) - rank(a);
  if (score !== 0) return score;
  return a.capabilityId.localeCompare(b.capabilityId);
}

function rank(node: CapabilityNode): number {
  const source = node.source === "BROWSER" ? 30 : node.source === "EXTERNAL_MCP" ? 10 : 100;
  const verification = node.verification === "UNAVAILABLE" ? 0 : 5;
  const risk = node.risk === "READ" || node.risk === "LOW" ? 3 : 1;
  return source + verification + risk;
}

function sourceFor(id: string, category: string, providerId?: string): CapabilitySource {
  if (id.startsWith("external.") || providerId === "mcp-federation") return "EXTERNAL_MCP";
  if (category === "BROWSER" || id.includes("browser.")) return "BROWSER";
  if (category === "MEDIA") return "MEDIA";
  if (providerId === "deployment" || id.startsWith("deployment.")) return "DEPLOYMENT";
  if (providerId) return "OTHER";
  return "NATIVE";
}

function holds(authz: AuthorizationService, principal: Principal, permissions: readonly string[]): boolean {
  try {
    authz.requireAll(principal, permissions as readonly Permission[]);
    return true;
  } catch {
    return false;
  }
}
