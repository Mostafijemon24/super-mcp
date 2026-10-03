import { Errors } from "@super-mcp/core";
import type { Database, Querier, TenantContext } from "./client.js";

/**
 * WordPress connection + pairing persistence (§8).
 *
 * Two trust zones live here:
 *  - Tenant-scoped repositories (run under `withTenant`, RLS-enforced) for
 *    dashboard-driven actions by an authenticated principal.
 *  - Owner-scoped admin operations (RLS-bypass) for the connector pairing/
 *    heartbeat path, where the caller is the connector itself (no principal) and
 *    the one-time token / HMAC signature is the proof of possession.
 */

export interface ConnectionFullRow {
  id: string;
  organization_id: string;
  user_id: string | null;
  provider_id: string;
  status: string;
  account: Record<string, unknown> | null;
  scopes: string[];
  credential_id: string | null;
  connector_version: string | null;
  last_heartbeat: string | null;
  failed_auth_count: number;
  paired_at: string | null;
  last_verified_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

const CONNECTION_COLUMNS = `id, organization_id, user_id, provider_id, status, account, scopes,
  credential_id, connector_version, last_heartbeat, failed_auth_count, paired_at,
  last_verified_at, last_error, created_at, updated_at`;

export interface PairingSessionRow {
  id: string;
  organization_id: string;
  website_id: string | null;
  connection_id: string | null;
  site_url: string;
  status: string;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
}

/** Tenant-scoped WordPress connection repository. */
export class WordPressConnectionRepository {
  constructor(private readonly db: Database) {}

  /**
   * Create a connection row in PAIRING state, bound to a website. The real
   * credential is attached later, during owner-side pairing completion.
   */
  createPairing(
    ctx: TenantContext,
    input: { websiteId: string; siteUrl: string },
  ): Promise<ConnectionFullRow> {
    return this.db.withTenant(ctx, async (q: Querier) => {
      const rows = await q.query<ConnectionFullRow>(
        `INSERT INTO connections (organization_id, user_id, provider_id, status, account, scopes)
         VALUES ($1, $2, 'wordpress', 'PAIRING', $3, '{}')
         RETURNING ${CONNECTION_COLUMNS}`,
        [
          ctx.organizationId,
          ctx.userId,
          JSON.stringify({ websiteId: input.websiteId, siteUrl: input.siteUrl }),
        ],
      );
      return rows[0]!;
    });
  }

  getFull(ctx: TenantContext, id: string): Promise<ConnectionFullRow | undefined> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<ConnectionFullRow>(
        `SELECT ${CONNECTION_COLUMNS} FROM connections WHERE id = $1 AND provider_id = 'wordpress'`,
        [id],
      );
      return rows[0];
    });
  }

  findByWebsite(ctx: TenantContext, websiteId: string): Promise<ConnectionFullRow[]> {
    return this.db.withTenant(ctx, (q) =>
      q.query<ConnectionFullRow>(
        `SELECT ${CONNECTION_COLUMNS} FROM connections
          WHERE provider_id = 'wordpress' AND account->>'websiteId' = $1
          ORDER BY created_at DESC`,
        [websiteId],
      ),
    );
  }

  listConnected(ctx: TenantContext): Promise<ConnectionFullRow[]> {
    return this.db.withTenant(ctx, (q) =>
      q.query<ConnectionFullRow>(
        `SELECT ${CONNECTION_COLUMNS} FROM connections
          WHERE provider_id = 'wordpress' AND status = 'CONNECTED'
          ORDER BY created_at DESC`,
      ),
    );
  }

  /** Record the outcome of an independently-executed connection/health probe. */
  markVerified(
    ctx: TenantContext,
    id: string,
    input: { ok: boolean; error?: string },
  ): Promise<void> {
    return this.db.withTenant(ctx, async (q) => {
      await q.query(
        `UPDATE connections
            SET last_verified_at = now(),
                last_error = $2,
                updated_at = now()
          WHERE id = $1 AND provider_id = 'wordpress'`,
        [id, input.ok ? null : (input.error ?? "verification failed")],
      );
    });
  }
}

/** Tenant-scoped pairing-session repository (create / list / revoke). */
export class PairingRepository {
  constructor(private readonly db: Database) {}

  create(
    ctx: TenantContext,
    input: {
      websiteId: string;
      connectionId: string;
      siteUrl: string;
      tokenHash: string;
      expiresAt: Date;
    },
  ): Promise<PairingSessionRow> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<PairingSessionRow>(
        `INSERT INTO pairing_sessions
           (organization_id, website_id, connection_id, site_url, token_hash, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, organization_id, website_id, connection_id, site_url, status, expires_at, consumed_at, created_at`,
        [
          ctx.organizationId,
          input.websiteId,
          input.connectionId,
          input.siteUrl,
          input.tokenHash,
          ctx.userId,
          input.expiresAt.toISOString(),
        ],
      );
      return rows[0]!;
    });
  }

  listPending(ctx: TenantContext): Promise<PairingSessionRow[]> {
    return this.db.withTenant(ctx, (q) =>
      q.query<PairingSessionRow>(
        `SELECT id, organization_id, website_id, connection_id, site_url, status, expires_at, consumed_at, created_at
           FROM pairing_sessions
          WHERE status = 'PENDING'
          ORDER BY created_at DESC`,
      ),
    );
  }

  revoke(ctx: TenantContext, id: string): Promise<number> {
    return this.db.withTenant(ctx, async (q) => {
      const rows = await q.query<{ id: string }>(
        `UPDATE pairing_sessions SET status = 'REVOKED'
          WHERE id = $1 AND status = 'PENDING' RETURNING id`,
        [id],
      );
      return rows.length;
    });
  }
}

export interface ConsumedPairing {
  readonly id: string;
  readonly organizationId: string;
  readonly connectionId: string | null;
  readonly websiteId: string | null;
  readonly siteUrl: string;
}

export interface ConnectorAuthRow {
  readonly id: string;
  readonly organizationId: string;
  readonly status: string;
  readonly credentialId: string | null;
}

/**
 * Owner-scoped (RLS-bypass) connector admin operations.
 *
 * These exist because the connector has NO authenticated principal: during
 * pairing it presents a one-time token; afterwards it authenticates each request
 * with an HMAC signature. The DB access is keyed by token hash / connection id
 * and never trusts an org id supplied by the caller.
 */
export class ConnectorAdminRepository {
  constructor(private readonly owner: Database) {}

  /**
   * Atomically consume a pairing token: only a PENDING, unexpired row matching
   * the hash is flipped to CONSUMED. The single UPDATE guarantees single-use even
   * under concurrent attempts (a second caller matches zero rows).
   */
  async consumePairing(tokenHash: string, now: Date = new Date()): Promise<ConsumedPairing> {
    const rows = await this.owner.query<{
      id: string;
      organization_id: string;
      connection_id: string | null;
      website_id: string | null;
      site_url: string;
    }>(
      `UPDATE pairing_sessions
          SET status = 'CONSUMED', consumed_at = now()
        WHERE token_hash = $1 AND status = 'PENDING' AND expires_at > $2
        RETURNING id, organization_id, connection_id, website_id, site_url`,
      [tokenHash, now.toISOString()],
    );
    const row = rows[0];
    if (!row) {
      throw Errors.unauthorized("Invalid, expired, or already-used pairing token");
    }
    return {
      id: row.id,
      organizationId: row.organization_id,
      connectionId: row.connection_id,
      websiteId: row.website_id,
      siteUrl: row.site_url,
    };
  }

  /** Activate a connection after successful pairing (owner path). */
  async activateConnection(input: {
    connectionId: string;
    organizationId: string;
    credentialId: string;
    scopes: readonly string[];
    account: Record<string, unknown>;
    connectorVersion: string;
  }): Promise<void> {
    const rows = await this.owner.query<{ id: string }>(
      `UPDATE connections
          SET status = 'CONNECTED',
              credential_id = $3,
              scopes = $4,
              account = account || $5::jsonb,
              connector_version = $6,
              paired_at = now(),
              last_verified_at = now(),
              last_error = NULL,
              updated_at = now()
        WHERE id = $1 AND organization_id = $2 AND provider_id = 'wordpress'
        RETURNING id`,
      [
        input.connectionId,
        input.organizationId,
        input.credentialId,
        input.scopes as string[],
        JSON.stringify(input.account),
        input.connectorVersion,
      ],
    );
    if (rows.length === 0) {
      throw Errors.internal("Pairing connection row not found during activation");
    }
  }

  /** Fetch the minimal fields needed to verify a connector-signed request. */
  async getConnectorAuth(connectionId: string): Promise<ConnectorAuthRow | undefined> {
    const rows = await this.owner.query<{
      id: string;
      organization_id: string;
      status: string;
      credential_id: string | null;
    }>(
      `SELECT id, organization_id, status, credential_id
         FROM connections WHERE id = $1 AND provider_id = 'wordpress'`,
      [connectionId],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      organizationId: row.organization_id,
      status: row.status,
      credentialId: row.credential_id,
    };
  }

  async recordHeartbeat(input: {
    connectionId: string;
    organizationId: string;
    connectorVersion?: string;
  }): Promise<void> {
    await this.owner.query(
      `UPDATE connections
          SET last_heartbeat = now(),
              connector_version = COALESCE($3, connector_version),
              failed_auth_count = 0,
              updated_at = now()
        WHERE id = $1 AND organization_id = $2 AND provider_id = 'wordpress'`,
      [input.connectionId, input.organizationId, input.connectorVersion ?? null],
    );
  }
}
