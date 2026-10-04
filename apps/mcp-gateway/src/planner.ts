import { ProviderStatus } from "@super-mcp/core";
import { Database } from "@super-mcp/database";
import type { ProviderRegistry, ToolExecutor, ToolRegistry } from "@super-mcp/registry";
import { PgPlannerStore, PlannerService, createPlannerTools, plannerProvider } from "@super-mcp/planner";

/**
 * Phase 20 composition. Planning tools are mounted only when a database is
 * configured. No model is called at startup, and no plan is executed.
 */
export function isPlannerConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.PLANNER_MODEL_API_KEY?.trim() && env.DATABASE_URL?.trim());
}

export function buildPlannerVertical(deps: {
  registry: ToolRegistry;
  providers: ProviderRegistry;
  executor: ToolExecutor;
}): { service: PlannerService } {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl || !process.env.PLANNER_MODEL_API_KEY?.trim()) throw new Error("Planner model is not configured");
  const service = new PlannerService({
    registry: deps.registry,
    providers: deps.providers,
    executor: deps.executor,
    store: new PgPlannerStore(new Database(databaseUrl)),
  });
  deps.providers.register(plannerProvider, ProviderStatus.HEALTHY);
  for (const tool of createPlannerTools(service)) deps.registry.registerTool(tool);
  return { service };
}
