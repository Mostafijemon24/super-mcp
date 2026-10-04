/**
 * GitHub connection capability scopes (§36).
 *
 * These are CAPABILITY grants recorded on the connection, mapped from the GitHub
 * App INSTALLATION permissions (see permission-mapper.ts). They are DISTINCT from:
 *   - internal RBAC permissions (`github.*` in @super-mcp/authorization, §35), and
 *   - the App's GitHub-side permissions.
 *
 * Two-layer authorization (§36): a user may hold the `github.pull_requests.merge`
 * RBAC permission, but a merge still fails with SCOPE_REQUIRED if the specific
 * installation was not granted the `github.pull_requests.write` capability. Least
 * privilege by default; a missing scope is a typed failure, never a silent
 * downgrade.
 */
export const GH_SCOPES = {
  METADATA_READ: "github.metadata.read",
  CONTENTS_READ: "github.contents.read",
  CONTENTS_WRITE: "github.contents.write",
  ISSUES_READ: "github.issues.read",
  ISSUES_WRITE: "github.issues.write",
  PULL_REQUESTS_READ: "github.pull_requests.read",
  PULL_REQUESTS_WRITE: "github.pull_requests.write",
  CHECKS_READ: "github.checks.read",
  ACTIONS_READ: "github.actions.read",
  ACTIONS_WRITE: "github.actions.write",
  DEPLOYMENTS_READ: "github.deployments.read",
} as const;

export type GitHubScope = (typeof GH_SCOPES)[keyof typeof GH_SCOPES];

export const GITHUB_PROVIDER_ID = "github";

export const KNOWN_GITHUB_SCOPES: readonly string[] = Object.values(GH_SCOPES);
