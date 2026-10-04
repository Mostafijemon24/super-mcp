import { readFileSync, statSync } from "node:fs";

const file = process.env.SUPER_MCP_WORKER_HEALTH_FILE || "/tmp/super-mcp-worker-health.json";
const maxAgeMs = 30_000;

try {
  const stat = statSync(file);
  if (Date.now() - stat.mtimeMs > maxAgeMs) process.exit(1);
  const body = JSON.parse(readFileSync(file, "utf8")) as { alive?: boolean; fatalError?: string | null };
  if (body.alive !== true || body.fatalError) process.exit(1);
  process.exit(0);
} catch {
  process.exit(1);
}
