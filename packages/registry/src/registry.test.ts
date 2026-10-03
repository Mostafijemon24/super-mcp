import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ProviderStatus } from "@super-mcp/core";
import { AuthorizationService, type Principal } from "@super-mcp/authorization";
import {
  ProviderRegistry,
  ToolCategory,
  ToolExecutor,
  ToolRegistry,
  ToolRiskLevel,
  ToolStatus,
  type ConnectionChecker,
  type ExecutionContext,
  type OrgPolicyProvider,
  type ToolDefinition,
} from "./index.js";

const owner: Principal = { userId: "u1", organizationId: "o1", role: "OWNER" };
const viewer: Principal = { userId: "u2", organizationId: "o1", role: "VIEWER" };

function ctx(principal: Principal, approval?: boolean): ExecutionContext {
  return {
    principal,
    requestId: "req_1",
    executionId: "exec_1",
    ...(approval !== undefined ? { approval: { approved: approval } } : {}),
  };
}

function baseTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    id: "website.repair",
    name: "Website Repair",
    version: "1.0.0",
    description: "Repair a website issue.",
    category: ToolCategory.WEBSITE,
    inputSchema: z.object({ url: z.string().url() }),
    riskLevel: ToolRiskLevel.MEDIUM,
    permissions: ["website.write"],
    requiresApproval: false,
    isIdempotent: true,
    supportsRollback: true,
    supportsVerification: false,
    status: ToolStatus.ACTIVE,
    handler: async (input) => ({ repaired: input.url }),
    ...overrides,
  };
}

describe("ToolRegistry", () => {
  let reg: ToolRegistry;
  beforeEach(() => {
    reg = new ToolRegistry();
  });

  it("registers and resolves tools; rejects duplicates and bad ids", () => {
    reg.registerTool(baseTool());
    expect(reg.get("website.repair")?.name).toBe("Website Repair");
    expect(() => reg.registerTool(baseTool())).toThrow(/already registered/);
    expect(() => reg.registerTool(baseTool({ id: "BadId" }))).toThrow(/Invalid tool id/);
  });

  it("resolves the latest version by default", () => {
    reg.registerTool(baseTool({ version: "1.0.0" }));
    reg.registerTool(baseTool({ version: "1.2.0" }));
    expect(reg.get("website.repair")?.version).toBe("1.2.0");
    expect(reg.get("website.repair", "1.0.0")?.version).toBe("1.0.0");
  });

  it("hides tools the principal lacks permission for (§63)", () => {
    reg.registerTool(baseTool()); // requires website.write
    expect(reg.list({ principal: owner }).map((t) => t.id)).toContain("website.repair");
    expect(reg.list({ principal: viewer }).map((t) => t.id)).not.toContain("website.repair");
  });

  it("hides disabled tools and flags deprecated ones", () => {
    reg.registerTool(baseTool({ id: "a.disabled", status: ToolStatus.DISABLED }));
    reg.registerTool(baseTool({ id: "a.deprecated", status: ToolStatus.DEPRECATED }));
    const visible = reg.list({ principal: owner }).map((t) => t.id);
    expect(visible).not.toContain("a.disabled");
    expect(visible).not.toContain("a.deprecated");
    const withDep = reg.list({ principal: owner, includeDeprecated: true });
    expect(withDep.find((t) => t.id === "a.deprecated")?.deprecated).toBe(true);
  });

  it("searches and discovers capabilities", () => {
    reg.registerTool(baseTool());
    reg.registerTool(baseTool({ id: "seo.audit", category: ToolCategory.SEO, permissions: [], description: "Audit SEO." }));
    expect(reg.searchTools("repair").map((t) => t.id)).toContain("website.repair");
    expect(reg.discoverCapabilities("seo")).toContain("seo.audit");
  });
});

describe("ProviderRegistry", () => {
  it("tracks health and usability", async () => {
    const pr = new ProviderRegistry();
    pr.register({ id: "google-ads", name: "Google Ads", version: "1", category: "ADS", capabilities: ["ads.manage"] });
    expect(pr.isUsable("google-ads")).toBe(true);
    pr.disable("google-ads");
    expect(pr.isUsable("google-ads")).toBe(false);
    expect(await pr.health("missing")).toBe(ProviderStatus.UNAVAILABLE);
  });
});

describe("ToolExecutor pipeline (§71–73)", () => {
  let reg: ToolRegistry;
  let providers: ProviderRegistry;
  beforeEach(() => {
    reg = new ToolRegistry();
    providers = new ProviderRegistry();
  });

  function executor(extra: Partial<ConstructorParameters<typeof ToolExecutor>[0]> = {}) {
    return new ToolExecutor({ registry: reg, providers, authz: new AuthorizationService(), ...extra });
  }

  it("executes a valid call and returns output", async () => {
    reg.registerTool(baseTool());
    const res = await executor().execute("website.repair", { url: "https://x.example" }, ctx(owner));
    expect(res.output).toEqual({ repaired: "https://x.example" });
    expect(res.toolVersion).toBe("1.0.0");
  });

  it("rejects unknown tool with CAPABILITY_NOT_SUPPORTED", async () => {
    await expect(executor().execute("nope.tool", {}, ctx(owner))).rejects.toMatchObject({
      code: "CAPABILITY_NOT_SUPPORTED",
    });
  });

  it("rejects invalid input with VALIDATION", async () => {
    reg.registerTool(baseTool());
    await expect(
      executor().execute("website.repair", { url: "not-a-url" }, ctx(owner)),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("denies when principal lacks permission", async () => {
    reg.registerTool(baseTool());
    await expect(
      executor().execute("website.repair", { url: "https://x.example" }, ctx(viewer)),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("returns CONNECTION_REQUIRED when provider not connected", async () => {
    reg.registerTool(baseTool({ requiresConnection: "google-ads" }));
    const connections: ConnectionChecker = {
      async check() {
        return { connected: false, scopes: [] };
      },
    };
    await expect(
      executor({ connections }).execute("website.repair", { url: "https://x.example" }, ctx(owner)),
    ).rejects.toMatchObject({ code: "CONNECTION_REQUIRED" });
  });

  it("returns SCOPE_REQUIRED when connected but missing scope", async () => {
    reg.registerTool(baseTool({ requiresConnection: "google-ads", scopes: ["ads.write"] }));
    const connections: ConnectionChecker = {
      async check() {
        return { connected: true, scopes: ["ads.read"] };
      },
    };
    await expect(
      executor({ connections }).execute("website.repair", { url: "https://x.example" }, ctx(owner)),
    ).rejects.toMatchObject({ code: "SCOPE_REQUIRED" });
  });

  it("returns PROVIDER_UNAVAILABLE when provider disabled", async () => {
    reg.registerTool(baseTool({ providerId: "google-ads" }));
    providers.register({ id: "google-ads", name: "Google Ads", version: "1", category: "ADS", capabilities: [] });
    providers.disable("google-ads");
    await expect(
      executor().execute("website.repair", { url: "https://x.example" }, ctx(owner)),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("requires approval for HIGH risk and proceeds once approved", async () => {
    reg.registerTool(baseTool({ riskLevel: ToolRiskLevel.HIGH }));
    const ex = executor();
    await expect(
      ex.execute("website.repair", { url: "https://x.example" }, ctx(owner)),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    const res = await ex.execute("website.repair", { url: "https://x.example" }, ctx(owner, true));
    expect(res.output).toEqual({ repaired: "https://x.example" });
  });

  it("enforces org deny-list policy (deny wins)", async () => {
    reg.registerTool(baseTool());
    const orgPolicy: OrgPolicyProvider = {
      async getPolicy() {
        return { allowedTools: null, deniedTools: ["website.repair"] };
      },
    };
    await expect(
      executor({ orgPolicy }).execute("website.repair", { url: "https://x.example" }, ctx(owner)),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("fails verification when verify() returns false", async () => {
    reg.registerTool(
      baseTool({ supportsVerification: true, verify: async () => false }),
    );
    await expect(
      executor().execute("website.repair", { url: "https://x.example" }, ctx(owner)),
    ).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
  });

  it("audits both success and failure", async () => {
    const entries: string[] = [];
    reg.registerTool(baseTool());
    const ex = executor({
      auditor: { async record(e) { entries.push(e.result); } },
    });
    await ex.execute("website.repair", { url: "https://x.example" }, ctx(owner));
    await ex.execute("website.repair", { url: "bad" }, ctx(owner)).catch(() => undefined);
    expect(entries).toContain("SUCCESS");
    expect(entries).toContain("FAILURE");
  });
});
