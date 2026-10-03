import { Errors } from "@super-mcp/core";
import { permissionsForRole, type Permission, type Role } from "./permissions.js";

/**
 * The authenticated principal within a resolved tenant context (§5).
 * `organizationId`/`role` come from a verified membership, never from tool input.
 */
export interface Principal {
  readonly userId: string;
  readonly organizationId: string;
  readonly role: Role;
}

/**
 * AuthorizationService (§18) — the single RBAC decision point shared by the REST
 * API, MCP tools, background workers, connectors and the admin dashboard.
 *
 * It answers *internal* permission questions only. Tenant row-scoping is enforced
 * independently by Postgres RLS; provider scope checks live in the tool executor.
 */
export class AuthorizationService {
  can(principal: Principal, permission: Permission): boolean {
    return permissionsForRole(principal.role).has(permission);
  }

  /** Throw `UNAUTHORIZED` unless the principal holds the permission. */
  authorize(principal: Principal, permission: Permission): void {
    if (!this.can(principal, permission)) {
      throw Errors.unauthorized(
        `Role ${principal.role} lacks required permission: ${permission}`,
        { details: { permission, role: principal.role } },
      );
    }
  }

  /** Alias matching the spec's API surface (§18). */
  requirePermission(principal: Principal, permission: Permission): void {
    this.authorize(principal, permission);
  }

  /** Require all of the listed permissions (AND semantics). */
  requireAll(principal: Principal, permissions: readonly Permission[]): void {
    for (const p of permissions) this.authorize(principal, p);
  }
}
