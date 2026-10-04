import pg from "pg";
import { Errors } from "@super-mcp/core";

const { Pool } = pg;
export type PoolClient = pg.PoolClient;
export type QueryResultRow = pg.QueryResultRow;

/**
 * Server-side tenant context (§5). This is ALWAYS resolved from the
 * authenticated principal — never from an organization_id supplied by an AI tool
 * call (§5, §28).
 */
export interface TenantContext {
  readonly userId: string;
  readonly organizationId: string;
}

/** A query executor scoped to an open transaction. */
export interface Querier {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
}

function querier(client: PoolClient): Querier {
  return {
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const res = await client.query<T>(text, params ? [...params] : undefined);
      return res.rows;
    },
  };
}

export class Database {
  private readonly pool: pg.Pool;

  constructor(connectionString: string, options?: pg.PoolConfig) {
    this.pool = new Pool({ connectionString, ...options });
  }

  /** Raw pooled query with NO tenant context — use only for non-tenant data. */
  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: readonly unknown[],
  ): Promise<T[]> {
    const res = await this.pool.query<T>(text, params ? [...params] : undefined);
    return res.rows;
  }

  /**
   * Run `fn` inside a transaction with transaction-local tenant GUCs set via
   * `set_config(..., is_local => true)` (§6). RLS policies read these GUCs, so
   * every query inside is confined to the tenant — even if application code
   * forgets a `WHERE organization_id = ...` clause (§8).
   */
  async withTenant<T>(
    ctx: TenantContext,
    fn: (db: Querier) => Promise<T>,
  ): Promise<T> {
    if (!ctx.organizationId || !ctx.userId) {
      throw Errors.internal("withTenant requires both userId and organizationId");
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [ctx.userId]);
      await client.query("SELECT set_config('app.current_organization_id', $1, true)", [
        ctx.organizationId,
      ]);
      await client.query("SET LOCAL statement_timeout = '30s'");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '30s'");
      const result = await fn(querier(client));
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * User-scoped context (no organization). Used for cross-org operations such as
   * listing the organizations a user belongs to (§14), before a specific org is
   * resolved.
   */
  async withUser<T>(userId: string, fn: (db: Querier) => Promise<T>): Promise<T> {
    if (!userId) throw Errors.internal("withUser requires userId");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
      const result = await fn(querier(client));
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** Owner-role transaction. No tenant GUC is set. RLS still applies to the app role. */
  async transaction<T>(fn: (db: Querier) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(querier(client));
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
