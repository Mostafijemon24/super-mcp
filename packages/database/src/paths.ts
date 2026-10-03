import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Absolute path to the SQL migrations directory, resolved relative to this
 * module so it works whether running from `src` (tsx) or `dist` (compiled).
 */
export function migrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // src/paths.ts  → ../migrations ; dist/paths.js → ../migrations
  return join(here, "..", "migrations");
}
