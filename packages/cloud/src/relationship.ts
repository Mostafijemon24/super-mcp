/**
 * A GitHub repository and a cloud resource are not related because their names
 * match. Phase 14 deployment links are explicit binding records. This function
 * stays constant so a similar name is never treated as that link.
 */
export function namesImplyDeploymentRelationship(_left: string, _right: string): false {
  return false;
}

/** Tool ids that must never be registered. Generic cloud access is prohibited. */
export const FORBIDDEN_CLOUD_TOOL_IDS = [
  "cloud.request",
  "cloud.fetch",
  "cloud.execute",
  "cloud.resource.query",
  "cloud.api",
  "cloud.shell",
  "cloud.cli",
  "aws.cli",
  "aws.sts.assume-any-role",
  "aws.do-everything",
  "cloudflare.do-everything",
  "cloud.do-everything",
  "aws.request",
  "ecs.request",
  "github.request",
  "deployment.request",
  "cloud.deploy",
  "aws.deploy",
] as const;

/** Executors the cloud providers must never spawn. */
export const FORBIDDEN_CLOUD_EXECUTABLES = [
  "aws",
  "gcloud",
  "terraform",
  "kubectl",
  "helm",
  "docker",
  "ssh",
  "bash",
  "sh",
  "powershell",
] as const;
