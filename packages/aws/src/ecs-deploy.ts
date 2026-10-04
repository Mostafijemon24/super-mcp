import type { EcsTaskDefinitionUpdate } from "./types.js";

/**
 * The only object passed to ECS UpdateService.
 * Keeping it as its own value means a caller cannot spread desired count,
 * network configuration, or deployment settings into the mutation.
 */
export function ecsTaskDefinitionUpdateInput(input: EcsTaskDefinitionUpdate): EcsTaskDefinitionUpdate {
  return {
    cluster: input.cluster,
    service: input.service,
    taskDefinition: input.taskDefinition,
  };
}
