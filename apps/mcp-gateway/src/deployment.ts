import { Database, loadDatabaseConfig } from "@super-mcp/database";
import type { AwsService } from "@super-mcp/aws";
import type { GitHubService } from "@super-mcp/github";
import {
  AwsEcsDeploymentAdapter,
  DeploymentService,
  GitHubDeploymentAdapter,
  PgDeploymentStore,
  createDeploymentTools,
} from "@super-mcp/deployment";
import type { ToolRegistry } from "@super-mcp/registry";

/**
 * Phase 14 composition. Uses the GitHub and AWS services already constructed
 * for those verticals — no second connection manager and no second executor.
 * Tools register on the shared registry. The AWS provider is already registered.
 */
export function buildDeploymentVertical(deps: {
  registry: ToolRegistry;
  github: GitHubService;
  aws: AwsService;
}): { close(): Promise<void> } {
  const db = new Database(loadDatabaseConfig().appDatabaseUrl);
  const service = new DeploymentService({
    store: new PgDeploymentStore(db),
    github: new GitHubDeploymentAdapter(deps.github),
    ecs: new AwsEcsDeploymentAdapter(deps.aws),
  });
  for (const tool of createDeploymentTools(service)) deps.registry.registerTool(tool);
  return {
    async close() {
      await db.close();
    },
  };
}
