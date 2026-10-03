import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const { Client } = pg;

export interface MigrationResult {
  readonly applied: string[];
  readonly skipped: string[];
}

/**
 * Minimal, dependency-free SQL migration runner (§22).
 *
 * - Runs as the OWNER role (RLS-bypassing) so DDL and seed data are not blocked
 *   by tenant policies.
 * - Each `.sql` file is applied exactly once, inside its own transaction.
 * - Never drops databases or tables implicitly; migrations are forward-only SQL
 *   authored by hand.
 */
export async function runMigrations(
  ownerDatabaseUrl: string,
  migrationsDir: string,
): Promise<MigrationResult> {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const client = new Client({ connectionString: ownerDatabaseUrl });
  await client.connect();
  const applied: string[] = [];
  const skipped: string[] = [];
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    for (const file of files) {
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM schema_migrations WHERE id = $1",
        [file],
      );
      if (rows.length > 0) {
        skipped.push(file);
        continue;
      }
      const sql = readFileSync(join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (e) {
        await client.query("ROLLBACK");
        throw new Error(
          `Migration failed: ${file}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  } finally {
    await client.end();
  }
  return { applied, skipped };
}
