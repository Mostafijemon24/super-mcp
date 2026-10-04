import { Errors } from "@super-mcp/core";
import { ROLES, type Principal, type Role } from "@super-mcp/authorization";
import type { AuthIdentityStore, MembershipRepository } from "@super-mcp/database";
import type { AccessTokenClaims } from "@super-mcp/auth";

export type PrincipalResolver = (claims: AccessTokenClaims) => Promise<Principal>;

function toRole(value: unknown): Role | undefined {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value)
    ? (value as Role)
    : undefined;
}

/**
 * Default resolver (no database): derive the principal from token claims with a
 * LEAST-PRIVILEGE fallback role (VIEWER). Suitable for dev and for IdPs that mint
 * a verified `role` claim. Production should use the DB-backed resolver below.
 */
export const defaultPrincipalResolver: PrincipalResolver = async (claims) => {
  if (!claims.organizationId) {
    throw Errors.unauthorized("Access token is missing organization context");
  }
  return {
    userId: claims.subject,
    organizationId: claims.organizationId,
    role: toRole(claims.raw.role) ?? "VIEWER",
  };
};

/**
 * Production resolver: verify the membership in the database (§5, §15) and derive
 * the role from it. The organization in the token is trusted only after this
 * membership check succeeds.
 */
/**
 * Production resolver. The token subject is an external identifier, stored in
 * users.auth_subject. Organization and role come only from an ACTIVE membership.
 * Token organization and role claims are ignored.
 */
export function createAuthSubjectResolver(identities: AuthIdentityStore): PrincipalResolver {
  return async (claims) => {
    const email = typeof claims.raw.email === "string" ? claims.raw.email : undefined;
    const row = await identities.resolve(claims.subject, email);
    if (!(ROLES as readonly string[]).includes(row.role)) {
      throw Errors.unauthorized("Membership role is not recognized");
    }
    return {
      userId: row.userId,
      organizationId: row.organizationId,
      role: row.role as Role,
    };
  };
}

export function createDbPrincipalResolver(memberships: MembershipRepository): PrincipalResolver {
  return async (claims) => {
    if (!claims.organizationId) {
      throw Errors.unauthorized("Access token is missing organization context");
    }
    const ctx = await memberships.requireContext(claims.subject, claims.organizationId);
    return { userId: ctx.userId, organizationId: ctx.organizationId, role: ctx.role as Role };
  };
}
