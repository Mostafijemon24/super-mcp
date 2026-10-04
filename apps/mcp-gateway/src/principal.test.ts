import { describe, expect, it } from "vitest";
import type { AccessTokenClaims } from "@super-mcp/auth";
import type { AuthIdentityStore, MembershipRepository } from "@super-mcp/database";
import { createAuthSubjectResolver, createDbPrincipalResolver, defaultPrincipalResolver } from "./principal.js";

function claims(overrides: Partial<AccessTokenClaims> = {}): AccessTokenClaims {
  return {
    subject: "user_1",
    issuer: "https://auth.example.com/",
    audience: ["res"],
    scopes: [],
    organizationId: "org_1",
    expiresAt: 0,
    raw: {},
    ...overrides,
  };
}

describe("defaultPrincipalResolver", () => {
  it("defaults to least-privilege VIEWER", async () => {
    const p = await defaultPrincipalResolver(claims());
    expect(p).toEqual({ userId: "user_1", organizationId: "org_1", role: "VIEWER" });
  });

  it("honors a verified role claim", async () => {
    const p = await defaultPrincipalResolver(claims({ raw: { role: "ADMIN" } }));
    expect(p.role).toBe("ADMIN");
  });

  it("ignores an invalid role claim (falls back to VIEWER)", async () => {
    const p = await defaultPrincipalResolver(claims({ raw: { role: "SUPERGOD" } }));
    expect(p.role).toBe("VIEWER");
  });

  it("rejects tokens without organization context", async () => {
    await expect(
      defaultPrincipalResolver(claims({ organizationId: undefined })),
    ).rejects.toThrow(/organization context/);
  });
});

describe("createDbPrincipalResolver", () => {
  it("derives the role from verified membership", async () => {
    const fakeMemberships = {
      async requireContext(userId: string, organizationId: string) {
        return { userId, organizationId, role: "MANAGER" };
      },
    } as unknown as MembershipRepository;
    const resolve = createDbPrincipalResolver(fakeMemberships);
    const p = await resolve(claims({ raw: { role: "OWNER" } }));
    expect(p).toEqual({ userId: "user_1", organizationId: "org_1", role: "MANAGER" });
  });

  it("rejects a token whose organization is not the caller's membership", async () => {
    const fakeMemberships = {
      async requireContext(_userId: string, organizationId: string) {
        if (organizationId !== "org-a") throw new Error("not an active member");
        return { userId: "user_1", organizationId, role: "OPERATOR" };
      },
    } as unknown as MembershipRepository;
    const resolve = createDbPrincipalResolver(fakeMemberships);
    await expect(resolve(claims({ organizationId: "org-b" }))).rejects.toThrow(/not an active member/);
    const accepted = await resolve(claims({ organizationId: "org-a" }));
    expect(accepted.organizationId).toBe("org-a");
  });

  it("propagates membership rejection (non-member)", async () => {
    const fakeMemberships = {
      async requireContext() {
        throw new Error("not an active member");
      },
    } as unknown as MembershipRepository;
    const resolve = createDbPrincipalResolver(fakeMemberships);
    await expect(resolve(claims())).rejects.toThrow(/not an active member/);
  });
});

describe("createAuthSubjectResolver", () => {
  it("uses the membership role and ignores token organization and role claims", async () => {
    const identities = {
      async resolve(subject: string) {
        expect(subject).toBe("auth0|abc");
        return {
          userId: "11111111-1111-4111-8111-111111111111",
          organizationId: "22222222-2222-4222-8222-222222222222",
          role: "VIEWER",
        };
      },
    } as unknown as AuthIdentityStore;
    const principal = await createAuthSubjectResolver(identities)(claims({
      subject: "auth0|abc",
      organizationId: "org-from-token",
      raw: { role: "OWNER" },
    }));
    expect(principal).toEqual({
      userId: "11111111-1111-4111-8111-111111111111",
      organizationId: "22222222-2222-4222-8222-222222222222",
      role: "VIEWER",
    });
  });
});
