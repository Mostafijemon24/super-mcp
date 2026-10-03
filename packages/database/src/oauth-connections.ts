import type {
  Connection,
  ConnectionStore,
  PendingAuthorization,
  PendingAuthorizationStore,
} from "@super-mcp/connections";
import { ConnectionStatus } from "@super-mcp/core";
import type { Database } from "./client.js";

/**
 * Postgres-backed persistence for the universal OAuth connection subsystem
 * (Phase 9). Reuses the existing `connections` table (0001) — there is NO
 * parallel connection store.
 *
 * Trust model: these run under the OWNER role with an EXPLICIT `organization_id`
 * filter on every query (the same established pattern as `DbConnectionChecker`
 * and `ConnectorAdminRepository`). The `organizationId` is always derived from
 * the authenticated principal or the single-use pending-authorization row — it
 * is never taken from AI/tool input. A lookup for another tenant's id simply
 * matches zero rows (IDOR-safe → surfaces as NOT_FOUND upstream).
 */

interface ConnectionDbRow {
  id: string;
  organization_id: string;
  user_id: string | null;
  provider_id: string;
  status: string;
  account: Record<string, unknown> | null;
  scopes: string[];
  credential_id: string | null;
  created_at: string;
  updated_at: string;
  last_verified_at: string | null;
  last_error: string | null;
}

const COLUMNS = `id, organization_id, user_id, provider_id, status, account, scopes,
  credential_id, created_at, updated_at, last_verified_at, last_error`;

function toConnection(row: ConnectionDbRow): Connection {
  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id ?? "",
    providerId: row.provider_id,
    status: row.status as ConnectionStatus,
    ...(row.account ? { account: row.account as unknown as Connection["account"] } : {}),
    scopes: row.scopes ?? [],
    ...(row.credential_id ? { credentialId: row.credential_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_verified_at ? { lastVerifiedAt: row.last_verified_at } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
  };
}

export class PgConnectionStore implements ConnectionStore {
  constructor(private readonly owner: Database) {}

  async create(connection: Connection): Promise<void> {
    await this.owner.query(
      `INSERT INTO connections
         (id, organization_id, user_id, provider_id, status, account, scopes,
          credential_id, created_at, updated_at, last_verified_at, last_error)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)`,
      [
        connection.id,
        connection.organizationId,
        connection.userId || null,
        connection.providerId,
        connection.status,
        JSON.stringify(connection.account ?? {}),
        connection.scopes as string[],
        connection.credentialId ?? null,
        connection.createdAt,
        connection.updatedAt,
        connection.lastVerifiedAt ?? null,
        connection.lastError ?? null,
      ],
    );
  }

  async update(connection: Connection): Promise<void> {
    await this.owner.query(
      `UPDATE connections
          SET status = $3,
              account = $4::jsonb,
              scopes = $5,
              credential_id = $6,
              updated_at = $7,
              last_verified_at = $8,
              last_error = $9
        WHERE id = $1 AND organization_id = $2`,
      [
        connection.id,
        connection.organizationId,
        connection.status,
        JSON.stringify(connection.account ?? {}),
        connection.scopes as string[],
        connection.credentialId ?? null,
        connection.updatedAt,
        connection.lastVerifiedAt ?? null,
        connection.lastError ?? null,
      ],
    );
  }

  async get(id: string, organizationId: string): Promise<Connection | undefined> {
    const rows = await this.owner.query<ConnectionDbRow>(
      `SELECT ${COLUMNS} FROM connections WHERE id = $1 AND organization_id = $2`,
      [id, organizationId],
    );
    const row = rows[0];
    return row ? toConnection(row) : undefined;
  }

  async listByOrganization(organizationId: string): Promise<Connection[]> {
    const rows = await this.owner.query<ConnectionDbRow>(
      `SELECT ${COLUMNS} FROM connections WHERE organization_id = $1 ORDER BY created_at DESC`,
      [organizationId],
    );
    return rows.map(toConnection);
  }

  async listByProvider(organizationId: string, providerId: string): Promise<Connection[]> {
    const rows = await this.owner.query<ConnectionDbRow>(
      `SELECT ${COLUMNS} FROM connections
        WHERE organization_id = $1 AND provider_id = $2 ORDER BY created_at DESC`,
      [organizationId, providerId],
    );
    return rows.map(toConnection);
  }

  async delete(id: string, organizationId: string): Promise<void> {
    await this.owner.query(
      `DELETE FROM connections WHERE id = $1 AND organization_id = $2`,
      [id, organizationId],
    );
  }
}

interface PendingDbRow {
  state: string;
  organization_id: string;
  user_id: string;
  provider_id: string;
  code_verifier: string;
  redirect_uri: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
}

export class PgPendingAuthorizationStore implements PendingAuthorizationStore {
  constructor(private readonly owner: Database) {}

  async put(pending: PendingAuthorization): Promise<void> {
    await this.owner.query(
      `INSERT INTO oauth_pending_authorizations
         (state, organization_id, user_id, provider_id, code_verifier, redirect_uri, scopes, created_at, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        pending.state,
        pending.organizationId,
        pending.userId,
        pending.providerId,
        pending.codeVerifier,
        pending.redirectUri,
        pending.scopes as string[],
        pending.createdAt,
        pending.expiresAt,
      ],
    );
  }

  /** Single-use: the DELETE ... RETURNING consumes the row to prevent replay. */
  async take(state: string): Promise<PendingAuthorization | undefined> {
    const rows = await this.owner.query<PendingDbRow>(
      `DELETE FROM oauth_pending_authorizations WHERE state = $1 RETURNING *`,
      [state],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      state: row.state,
      organizationId: row.organization_id,
      userId: row.user_id,
      providerId: row.provider_id,
      codeVerifier: row.code_verifier,
      redirectUri: row.redirect_uri,
      scopes: row.scopes ?? [],
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }
}
