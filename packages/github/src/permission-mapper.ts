import { GH_SCOPES, type GitHubScope } from "./scopes.js";

/**
 * Map a GitHub App INSTALLATION permission set onto Super MCP connection
 * capability scopes (§36). This is the second authorization layer: the executor
 * compares a tool's required capability scope against the connection's granted
 * scopes, so an operation whose GitHub permission was never granted fails with
 * SCOPE_REQUIRED — never a silent downgrade, and without an unnecessary API call.
 *
 * GitHub permissions look like `{ contents: "write", issues: "read", ... }`. A
 * `write` grant implies the matching `read` capability.
 */
export function mapInstallationPermissions(
  permissions: Record<string, string> | undefined,
): GitHubScope[] {
  const scopes = new Set<GitHubScope>();
  const perms = permissions ?? {};
  const has = (name: string, level: "read" | "write"): boolean => {
    const v = perms[name];
    if (!v) return false;
    if (level === "read") return v === "read" || v === "write" || v === "admin";
    return v === "write" || v === "admin";
  };

  // `metadata` underpins all repository/branch/commit discovery.
  if (has("metadata", "read") || has("contents", "read")) scopes.add(GH_SCOPES.METADATA_READ);

  if (has("contents", "read")) scopes.add(GH_SCOPES.CONTENTS_READ);
  if (has("contents", "write")) {
    scopes.add(GH_SCOPES.CONTENTS_READ);
    scopes.add(GH_SCOPES.CONTENTS_WRITE);
  }

  if (has("issues", "read")) scopes.add(GH_SCOPES.ISSUES_READ);
  if (has("issues", "write")) {
    scopes.add(GH_SCOPES.ISSUES_READ);
    scopes.add(GH_SCOPES.ISSUES_WRITE);
  }

  if (has("pull_requests", "read")) scopes.add(GH_SCOPES.PULL_REQUESTS_READ);
  if (has("pull_requests", "write")) {
    scopes.add(GH_SCOPES.PULL_REQUESTS_READ);
    scopes.add(GH_SCOPES.PULL_REQUESTS_WRITE);
  }

  if (has("checks", "read")) scopes.add(GH_SCOPES.CHECKS_READ);

  if (has("actions", "read")) scopes.add(GH_SCOPES.ACTIONS_READ);
  if (has("actions", "write")) {
    scopes.add(GH_SCOPES.ACTIONS_READ);
    scopes.add(GH_SCOPES.ACTIONS_WRITE);
  }

  if (has("deployments", "read")) scopes.add(GH_SCOPES.DEPLOYMENTS_READ);

  return [...scopes];
}
