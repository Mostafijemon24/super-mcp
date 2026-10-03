import { loadDatabaseConfig } from "../config.js";
import { runMigrations } from "../migrator.js";
import { migrationsDir } from "../paths.js";

async function main(): Promise<void> {
  const config = loadDatabaseConfig();
  const result = await runMigrations(config.ownerDatabaseUrl, migrationsDir());
  console.log(
    JSON.stringify({ migrated: result.applied, skipped: result.skipped }, null, 2),
  );
}

main().catch((e) => {
  console.error("Migration error:", e instanceof Error ? e.message : e);
  process.exit(1);
});
