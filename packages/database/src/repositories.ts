import { Errors } from "@super-mcp/core";
import type { Database, Querier, TenantContext } from "./client.js";

/**
 * Tenant-scoped repositories. Every method runs inside `withTenant`, so RLS
 * confines all queries to the caller's organization. Crucially, lookups by `id`
 * alone are safe against IDOR (§11): a row from another tenant is invisible to
 * the policy and simply returns nothing.
 */

export interface WebsiteRow {
  id: string;
  organization_id: string;
  url: string;
  name: string | null;
  status: string;
  created_at: string;
}

export class WebsiteRepository {
  constructor(private readonly db: Database) {}

  create(ctx: TenantContext, input: { url: string; name?: string }): Promise<WebsiteRow> {
    return this.db.withTenant(ctx, async (q: Querier) => {
      const rows = await q.query<WebsiteRow>(
        `INSERT INTO websites (organization_id, url, name)
         VALUES ($1, $2, $3) RETURNING *`,
        [ctx.organizationId, input.url, input.name ?? null],
      );
      return rows[0]!;
    });
  }

  get(ctx: TenantContext, id: string): Promise<WebsiteRow | undefined> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<WebsiteRow>("SELECT * FROM websites WHERE id = $1", [id]);
      return rows[0];
    });
  }

  list(ctx: TenantContext): Promise<WebsiteRow[]> {
    return this.db.withTenant(ctx, (q) =>
      q.query<WebsiteRow>("SELECT * FROM websites ORDER BY created_at"),
    );
  }

  update(
    ctx: TenantContext,
    id: string,
    patch: { name?: string; status?: string },
  ): Promise<WebsiteRow | undefined> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<WebsiteRow>(
        `UPDATE websites SET
           name = COALESCE($2, name),
           status = COALESCE($3, status)
         WHERE id = $1 RETURNING *`,
        [id, patch.name ?? null, patch.status ?? null],
      );
      return rows[0];
    });
  }

  delete(ctx: TenantContext, id: string): Promise<number> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<{ id: string }>(
        "DELETE FROM websites WHERE id = $1 RETURNING id",
        [id],
      );
      return rows.length;
    });
  }
}

export interface ConnectionRow {
  id: string;
  organization_id: string;
  provider_id: string;
  status: string;
  created_at: string;
}

export class ConnectionRepository {
  constructor(private readonly db: Database) {}

  create(
    ctx: TenantContext,
    input: { providerId: string; status?: string },
  ): Promise<ConnectionRow> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<ConnectionRow>(
        `INSERT INTO connections (organization_id, user_id, provider_id, status)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [ctx.organizationId, ctx.userId, input.providerId, input.status ?? "CONNECTED"],
      );
      return rows[0]!;
    });
  }

  get(ctx: TenantContext, id: string): Promise<ConnectionRow | undefined> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<ConnectionRow>("SELECT * FROM connections WHERE id = $1", [id]);
      return rows[0];
    });
  }

  list(ctx: TenantContext): Promise<ConnectionRow[]> {
    return this.db.withTenant(ctx, (q) =>
      q.query<ConnectionRow>("SELECT * FROM connections ORDER BY created_at"),
    );
  }
}

export interface TaskRow {
  id: string;
  organization_id: string;
  status: string;
  command: string | null;
  created_at: string;
}

export class TaskRepository {
  constructor(private readonly db: Database) {}

  create(ctx: TenantContext, input: { command: string }): Promise<TaskRow> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<TaskRow>(
        `INSERT INTO tasks (organization_id, user_id, command)
         VALUES ($1, $2, $3) RETURNING *`,
        [ctx.organizationId, ctx.userId, input.command],
      );
      return rows[0]!;
    });
  }

  get(ctx: TenantContext, id: string): Promise<TaskRow | undefined> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<TaskRow>("SELECT * FROM tasks WHERE id = $1", [id]);
      return rows[0];
    });
  }

  /**
   * Worker-safe fetch (§25–26): a job referencing only a taskId MUST still be
   * validated against the organization context. Because this runs under
   * `withTenant`, a task from another org is invisible — the worker cannot act on
   * it even with a correct id.
   */
  getForWorker(ctx: TenantContext, taskId: string): Promise<TaskRow | undefined> {
    return this.get(ctx, taskId);
  }
}

export interface AuditRow {
  id: string;
  organization_id: string;
  actor_user_id: string | null;
  resource: string;
  action: string;
  result: string;
  created_at: string;
}

export class AuditRepository {
  constructor(private readonly db: Database) {}

  record(
    ctx: TenantContext,
    input: {
      resource: string;
      resourceId?: string;
      action: string;
      result: string;
      risk?: string;
      requestId?: string;
      details?: Record<string, unknown>;
    },
  ): Promise<AuditRow> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<AuditRow>(
        `INSERT INTO audit_logs
           (organization_id, actor_user_id, resource, resource_id, action, result, risk, request_id, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, organization_id, actor_user_id, resource, action, result, created_at`,
        [
          ctx.organizationId,
          ctx.userId,
          input.resource,
          input.resourceId ?? null,
          input.action,
          input.result,
          input.risk ?? null,
          input.requestId ?? null,
          input.details ? JSON.stringify(input.details) : null,
        ],
      );
      return rows[0]!;
    });
  }

  list(ctx: TenantContext): Promise<AuditRow[]> {
    return this.db.withTenant(ctx, (q) =>
      q.query<AuditRow>(
        "SELECT id, organization_id, actor_user_id, resource, action, result, created_at FROM audit_logs ORDER BY created_at DESC",
      ),
    );
  }
}

export interface OrganizationRow {
  id: string;
  name: string;
  status: string;
}

/** Membership / organization resolution (§13–15) — runs under user context. */
export class MembershipRepository {
  constructor(private readonly db: Database) {}

  /** List organizations the authenticated user belongs to (user-context, no org). */
  listOrganizationsForUser(userId: string): Promise<Array<OrganizationRow & { role: string }>> {
    return this.db.withUser(userId, (q) =>
      q.query<OrganizationRow & { role: string }>(
        `SELECT o.id, o.name, o.status, m.role
           FROM organizations o
           JOIN memberships m ON m.organization_id = o.id
          WHERE m.user_id = $1 AND m.status = 'ACTIVE'
          ORDER BY o.name`,
        [userId],
      ),
    );
  }

  /** Verify membership before establishing a tenant context (org switching, §15). */
  resolveMembership(
    userId: string,
    organizationId: string,
  ): Promise<{ role: string; status: string } | undefined> {
    return this.db.withUser(userId, async (q) => {
      const rows = await q.query<{ role: string; status: string }>(
        `SELECT role, status FROM memberships
          WHERE user_id = $1 AND organization_id = $2`,
        [userId, organizationId],
      );
      return rows[0];
    });
  }

  /**
   * Resolve a trusted `TenantContext` from an authenticated principal (§5).
   *
   * This is the gate that MUST precede any `withTenant` call: RLS enforces
   * org-scoping, but the *assignment* of `organizationId` to the context is only
   * safe if membership is verified here. An `organizationId` supplied by a tool
   * call is never trusted directly.
   */
  async requireContext(
    userId: string,
    organizationId: string,
  ): Promise<{ userId: string; organizationId: string; role: string }> {
    const membership = await this.resolveMembership(userId, organizationId);
    if (!membership || membership.status !== "ACTIVE") {
      throw Errors.unauthorized(
        `User ${userId} is not an active member of organization ${organizationId}`,
      );
    }
    return { userId, organizationId, role: membership.role };
  }
}
