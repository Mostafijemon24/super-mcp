import { env } from "@super-mcp/core";

/**
 * Database connection configuration.
 *
 * Two distinct roles implement the privilege separation required by §9:
 *  - `appDatabaseUrl`   → non-privileged role (RLS enforced). Used for ALL
 *                         request/tool/worker traffic.
 *  - `ownerDatabaseUrl` → table-owner role (bypasses RLS). Used ONLY for
 *                         migrations and seeding. Never exposed to tool execution.
 */
export interface DatabaseConfig {
  readonly appDatabaseUrl: string;
  readonly ownerDatabaseUrl: string;
}

export function loadDatabaseConfig(): DatabaseConfig {
  return {
    appDatabaseUrl: env.string("DATABASE_URL"),
    // Falls back to the app URL only if an explicit owner URL is absent; in
    // production these MUST differ.
    ownerDatabaseUrl: env.optional("MIGRATION_DATABASE_URL") ?? env.string("DATABASE_URL"),
  };
}
