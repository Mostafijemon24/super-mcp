import { Database } from "@super-mcp/database";
import { assessHealth, type HealthReport } from "@super-mcp/operations";
import { EnvelopeCipher } from "@super-mcp/security";

export function createReadinessProbe(input: {
  readonly authEnabled: boolean;
  readonly databaseUrl?: string;
  readonly encryptionKey?: string;
  readonly database?: Database;
}): () => Promise<HealthReport> {
  return async () => {
    let databaseOk = false;
    let queueOk = false;
    let secretOk = false;
    if (input.encryptionKey) {
      try {
        new EnvelopeCipher({ masterKeyBase64: input.encryptionKey });
        secretOk = true;
      } catch {
        secretOk = false;
      }
    }
    const database = input.database ?? (input.databaseUrl ? new Database(input.databaseUrl, { connectionTimeoutMillis: 2_000 }) : undefined);
    const owned = !input.database && database !== undefined;
    try {
      if (database) {
        await database.query("SELECT 1 AS ok");
        databaseOk = true;
        const rows = await database.query<{ name: string | null }>(
          "SELECT to_regclass('public.control_executions') AS name",
        );
        queueOk = Boolean(rows[0]?.name);
      }
    } catch {
      databaseOk = false;
      queueOk = false;
    } finally {
      if (owned) await database?.close().catch(() => undefined);
    }
    return assessHealth({
      processAlive: true,
      database: databaseOk,
      queue: queueOk,
      configValid: input.authEnabled,
      secretProvider: secretOk,
      optionalProvidersMissing: true,
      degraded: false,
      recovering: false,
    });
  };
}
