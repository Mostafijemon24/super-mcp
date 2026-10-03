import { describe, expect, it } from "vitest";
import { AuthorizationService, type Principal } from "./index.js";

const svc = new AuthorizationService();

function principal(role: Principal["role"]): Principal {
  return { userId: "u1", organizationId: "o1", role };
}

describe("AuthorizationService", () => {
  it("OWNER and ADMIN have full access", () => {
    expect(svc.can(principal("OWNER"), "website.delete")).toBe(true);
    expect(svc.can(principal("ADMIN"), "organization.manage")).toBe(true);
  });

  it("VIEWER is read-only", () => {
    expect(svc.can(principal("VIEWER"), "website.read")).toBe(true);
    expect(svc.can(principal("VIEWER"), "website.write")).toBe(false);
    expect(svc.can(principal("VIEWER"), "tool.execute")).toBe(false);
  });

  it("OPERATOR can execute tools but not delete websites", () => {
    expect(svc.can(principal("OPERATOR"), "tool.execute")).toBe(true);
    expect(svc.can(principal("OPERATOR"), "website.delete")).toBe(false);
  });

  it("DEVELOPER can manage MCP + tools but not delete websites", () => {
    expect(svc.can(principal("DEVELOPER"), "mcp.manage")).toBe(true);
    expect(svc.can(principal("DEVELOPER"), "tool.manage")).toBe(true);
    expect(svc.can(principal("DEVELOPER"), "website.delete")).toBe(false);
  });

  it("authorize throws UNAUTHORIZED when lacking permission", () => {
    expect(() => svc.authorize(principal("VIEWER"), "website.write")).toThrow(
      /lacks required permission/,
    );
    expect(() => svc.authorize(principal("OWNER"), "website.write")).not.toThrow();
  });

  it("requireAll enforces AND semantics", () => {
    expect(() =>
      svc.requireAll(principal("OPERATOR"), ["website.read", "website.write"]),
    ).not.toThrow();
    expect(() =>
      svc.requireAll(principal("OPERATOR"), ["website.read", "website.delete"]),
    ).toThrow();
  });
});
