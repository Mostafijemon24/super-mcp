import type { Database } from "./client.js";

/**
 * Administrative bootstrap operations (user/org/membership creation).
 *
 * These are privileged: creating a user or organization cannot satisfy normal
 * tenant RLS (the new row is not yet owned by the current principal). They MUST
 * run on the OWNER database instance (RLS-bypassing) and are never reachable from
 * tool execution (§9). At runtime this maps to a controlled sign-up / invite flow.
 */
export class AdminBootstrap {
  constructor(private readonly owner: Database) {}

  async createUser(input: { email: string; displayName?: string }): Promise<{ id: string }> {
    const rows = await this.owner.query<{ id: string }>(
      `INSERT INTO users (email, display_name) VALUES ($1, $2)
       ON CONFLICT (lower(email)) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      [input.email, input.displayName ?? null],
    );
    return rows[0]!;
  }

  async createOrganization(input: { name: string }): Promise<{ id: string }> {
    const rows = await this.owner.query<{ id: string }>(
      `INSERT INTO organizations (name) VALUES ($1) RETURNING id`,
      [input.name],
    );
    return rows[0]!;
  }

  async addMembership(input: {
    organizationId: string;
    userId: string;
    role: "OWNER" | "ADMIN" | "MANAGER" | "OPERATOR" | "DEVELOPER" | "VIEWER";
  }): Promise<{ id: string }> {
    const rows = await this.owner.query<{ id: string }>(
      `INSERT INTO memberships (organization_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role
       RETURNING id`,
      [input.organizationId, input.userId, input.role],
    );
    return rows[0]!;
  }
}
