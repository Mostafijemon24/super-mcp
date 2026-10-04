import { Errors } from "@super-mcp/core";
import type { Querier } from "./client.js";

const PROVIDER = "auth0";
const ORG_NAME = "Default Organization";

export interface ResolvedIdentity {
  readonly userId: string;
  readonly organizationId: string;
  readonly role: string;
}

export interface IdentityDatabase {
  transaction<T>(fn: (db: Querier) => Promise<T>): Promise<T>;
}

/**
 * Bind a verified token subject to an internal user.
 * The subject is stored as text. It is not required to be a UUID.
 * Organization and role come from memberships, not from token claims.
 * The first unseen subject gets one organization and an OWNER membership.
 * A known subject with no ACTIVE membership is rejected and is not provisioned again.
 */
export class AuthIdentityStore {
  constructor(private readonly db: IdentityDatabase) {}

  async resolve(subject: string, emailHint?: string): Promise<ResolvedIdentity> {
    const authSubject = subject.trim();
    if (!authSubject || authSubject.length > 512) {
      throw Errors.unauthenticated("Access token subject is missing");
    }
    const existing = await this.db.transaction((q) => lookup(q, authSubject));
    if (existing === "inactive") {
      throw Errors.unauthorized("Access token subject has no active membership");
    }
    if (existing) return existing;
    try {
      return await this.db.transaction((q) => bootstrap(q, authSubject, emailHint));
    } catch (error) {
      if (pgConstraint(error) === "users_auth_identity_key") {
        const again = await this.db.transaction((q) => lookup(q, authSubject));
        if (again && again !== "inactive") return again;
      }
      if (pgConstraint(error) === "users_email_key") {
        return await this.db.transaction((q) =>
          bootstrap(q, authSubject, undefined, true),
        );
      }
      throw error;
    }
  }
}

async function lookup(q: Querier, authSubject: string): Promise<ResolvedIdentity | "inactive" | undefined> {
  const rows = await q.query<{ user_id: string; organization_id: string | null; role: string | null }>(
    `SELECT u.id AS user_id, m.organization_id, m.role
       FROM users u
       LEFT JOIN LATERAL (
         SELECT organization_id, role
           FROM memberships
          WHERE user_id = u.id AND status = 'ACTIVE'
          ORDER BY CASE role WHEN 'OWNER' THEN 0 ELSE 1 END, created_at
          LIMIT 1
       ) m ON true
      WHERE u.auth_provider = $1 AND u.auth_subject = $2`,
    [PROVIDER, authSubject],
  );
  const row = rows[0];
  if (!row) return undefined;
  if (!row.organization_id || !row.role) return "inactive";
  return { userId: row.user_id, organizationId: row.organization_id, role: row.role };
}

async function bootstrap(
  q: Querier,
  authSubject: string,
  emailHint: string | undefined,
  forceSyntheticEmail = false,
): Promise<ResolvedIdentity> {
  const already = await lookup(q, authSubject);
  if (already === "inactive") {
    throw Errors.unauthorized("Access token subject has no active membership");
  }
  if (already) return already;
  const org = await q.query<{ id: string }>(
    "INSERT INTO organizations (name) VALUES ($1) RETURNING id",
    [ORG_NAME],
  );
  const organizationId = org[0]!.id;
  const user = await q.query<{ id: string }>(
    `INSERT INTO users (email, auth_provider, auth_subject)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [emailFor(authSubject, forceSyntheticEmail ? undefined : emailHint), PROVIDER, authSubject],
  );
  const userId = user[0]!.id;
  await q.query(
    `INSERT INTO memberships (organization_id, user_id, role, status)
     VALUES ($1, $2, 'OWNER', 'ACTIVE')`,
    [organizationId, userId],
  );
  return { userId, organizationId, role: "OWNER" };
}

function emailFor(authSubject: string, emailHint?: string): string {
  const hinted = emailHint?.trim().toLowerCase();
  if (hinted && /^[^\s@]+@[^\s@]+$/.test(hinted)) return hinted;
  return `subject-${Buffer.from(authSubject).toString("base64url")}@bootstrap.invalid`;
}

function pgConstraint(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("constraint" in error)) return undefined;
  return String(error.constraint);
}
