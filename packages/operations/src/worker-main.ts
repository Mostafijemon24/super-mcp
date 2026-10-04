import { Database } from "@super-mcp/database";
import { productionClock } from "./clock.js";
import { PgControlStore } from "./pg-store.js";
import { ControlPlane } from "./service.js";
import { LiveWorld } from "./world.js";
import { loadWorkerConfig } from "./worker-config.js";
import { bindWorkerSignals, ProviderNotConfiguredEffect, WorkerRuntime } from "./worker.js";

export async function startProductionWorker(source: NodeJS.ProcessEnv = process.env): Promise<WorkerRuntime> {
  const config = loadWorkerConfig(source);
  const databaseUrl = source.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const workerId = source.SUPER_MCP_WORKER_ID?.trim() || `worker-${process.pid}`;
  const database = new Database(databaseUrl);
  const store = new PgControlStore(database);
  const clock = productionClock();
  const plane = new ControlPlane(store, new LiveWorld(), new ProviderNotConfiguredEffect(), config, clock);
  const runtime = new WorkerRuntime({
    plane,
    clock,
    workerId,
    pollIntervalMs: config.pollIntervalMs,
    concurrency: config.workerConcurrency,
    discoverOrganization: (now) => store.discoverOrganization(now),
    database,
    ...(source.SUPER_MCP_WORKER_HEALTH_FILE
      ? { healthFile: source.SUPER_MCP_WORKER_HEALTH_FILE }
      : {}),
    close: () => database.close(),
  });
  return runtime;
}

const direct = process.argv[1]?.endsWith("worker-main.js") || process.argv[1]?.endsWith("worker-main.ts");
if (direct) {
  startProductionWorker()
    .then((runtime) => {
      bindWorkerSignals(runtime, process);
      return runtime.run();
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.name : "WORKER_START_FAILED";
      process.stderr.write(`${message}\n`);
      process.exit(1);
    });
}
