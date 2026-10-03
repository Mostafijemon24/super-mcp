import {
  AuditRepository,
  Database,
  MembershipRepository,
  loadDatabaseConfig,
} from "@super-mcp/database";
import { AuthorizationService } from "@super-mcp/authorization";
import {
  ProviderRegistry,
  ToolExecutor,
  type AuditEntry,
  type Auditor,
  type ConnectionChecker,
  type ToolRegistry,
} from "@super-mcp/registry";
import { createDbPrincipalResolver, type PrincipalResolver } from "./principal.js";

/**
 * Shared, provider-agnostic execution infrastructure. The same generic
 * ConnectionChecker + Auditor + ToolExecutor serve every vertical (WordPress,
 * Google Ads, …) — there is ONE executor, so `tools/list` and `tools/call` are
 * uniform across providers and no provider has a private execution path.
 */

/** Org-level connection availability gate (owner read, explicit org filter). */
export class DbConnectionChecker implements ConnectionChecker {
  constructor(private readonly owner: Database) {}
  async check(
    organizationId: string,
    providerId: string,
  ): Promise<{ connected: boolean; scopes: readonly string[] }> {
    const rows = await this.owner.query<{ scopes: string[] }>(
      `SELECT scopes FROM connections
        WHERE organization_id = $1 AND provider_id = $2 AND status = 'CONNECTED'`,
      [organizationId, providerId],
    );
    const scopes = new Set<string>();
    for (const r of rows) for (const s of r.scopes ?? []) scopes.add(s);
    return { connected: rows.length > 0, scopes: [...scopes] };
  }
}

/** Persists every tool execution to the append-only audit log. */
export class DbAuditor implements Auditor {
  constructor(private readonly audits: AuditRepository) {}
  async record(entry: AuditEntry): Promise<void> {
    await this.audits.record(
      { userId: entry.actorUserId, organizationId: entry.organizationId },
      {
        resource: `tool:${entry.toolId}`,
        action: "execute",
        result: entry.result,
        risk: entry.riskLevel,
        requestId: entry.requestId,
        details: {
          toolVersion: entry.toolVersion,
          decision: entry.decision,
          durationMs: entry.durationMs,
          ...(entry.providerId ? { providerId: entry.providerId } : {}),
          ...(entry.error ? { error: entry.error } : {}),
        },
      },
    );
  }
}

export interface BaseGateway {
  readonly registry: ToolRegistry;
  readonly providers: ProviderRegistry;
  readonly executor: ToolExecutor;
  readonly resolvePrincipal: PrincipalResolver;
  close(): Promise<void>;
}

/**
 * Build a minimal base gateway (no vertical) with a generic DB-backed executor.
 * Used when WordPress is not configured but another vertical (e.g. Google Ads) is.
 */
export function buildBaseGateway(baseRegistry: ToolRegistry): BaseGateway {
  const dbConfig = loadDatabaseConfig();
  const appDb = new Database(dbConfig.appDatabaseUrl);
  const ownerDb = new Database(dbConfig.ownerDatabaseUrl);
  const audits = new AuditRepository(appDb);
  const memberships = new MembershipRepository(appDb);
  const providers = new ProviderRegistry();

  const executor = new ToolExecutor({
    registry: baseRegistry,
    providers,
    authz: new AuthorizationService(),
    connections: new DbConnectionChecker(ownerDb),
    auditor: new DbAuditor(audits),
  });

  return {
    registry: baseRegistry,
    providers,
    executor,
    resolvePrincipal: createDbPrincipalResolver(memberships),
    async close() {
      await Promise.all([appDb.close(), ownerDb.close()]);
    },
  };
}
