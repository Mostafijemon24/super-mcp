/**
 * Granular permission catalog (§17) and role → permission mapping (§16).
 *
 * Permissions are internal capability grants. They are DISTINCT from external
 * provider OAuth scopes (§42): e.g. the internal permission `tool.execute` vs the
 * Google OAuth scope `https://www.googleapis.com/auth/adwords`.
 */
export const PERMISSIONS = [
  "organization.read",
  "organization.manage",
  "website.read",
  "website.write",
  "website.delete",
  "connection.read",
  "connection.manage",
  "mcp.read",
  "mcp.manage",
  "tool.execute",
  "tool.manage",
  "task.read",
  "task.execute",
  "task.cancel",
  "audit.read",
  // WordPress vertical (§8). `wordpress.read`/`wordpress.diagnose` are
  // non-mutating; `wordpress.repair` gates state-changing fixes; `wordpress.connect`
  // gates pairing/connection provisioning.
  "wordpress.read",
  "wordpress.diagnose",
  "wordpress.repair",
  "wordpress.connect",
  // Google Ads vertical (Phase 9, §35). Read permissions are non-mutating;
  // `*.write` gate state-changing mutations; `campaign.plan` gates (read-only)
  // planning; `connect` gates OAuth connection provisioning. There is NO single
  // `googleads.admin` — least privilege by resource + verb.
  "googleads.account.read",
  "googleads.campaign.read",
  "googleads.adgroup.read",
  "googleads.keyword.read",
  "googleads.budget.read",
  "googleads.reporting.read",
  "googleads.campaign.plan",
  "googleads.campaign.write",
  "googleads.budget.write",
  "googleads.connect",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = [
  "OWNER",
  "ADMIN",
  "MANAGER",
  "OPERATOR",
  "DEVELOPER",
  "VIEWER",
] as const;

export type Role = (typeof ROLES)[number];

const ALL: readonly Permission[] = PERMISSIONS;

const READ_ONLY: readonly Permission[] = [
  "organization.read",
  "website.read",
  "connection.read",
  "mcp.read",
  "task.read",
  "audit.read",
  "wordpress.read",
  "googleads.account.read",
  "googleads.campaign.read",
  "googleads.adgroup.read",
  "googleads.keyword.read",
  "googleads.budget.read",
  "googleads.reporting.read",
];

/** All Google Ads read permissions (reused across several roles). */
const GOOGLEADS_READS: readonly Permission[] = [
  "googleads.account.read",
  "googleads.campaign.read",
  "googleads.adgroup.read",
  "googleads.keyword.read",
  "googleads.budget.read",
  "googleads.reporting.read",
];

/** Explicit, auditable role → permission matrix. No scattered role checks (§16). */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  OWNER: ALL,
  ADMIN: ALL,
  MANAGER: [
    "organization.read",
    "website.read",
    "website.write",
    "website.delete",
    "connection.read",
    "connection.manage",
    "mcp.read",
    "tool.execute",
    "task.read",
    "task.execute",
    "task.cancel",
    "audit.read",
    "wordpress.read",
    "wordpress.diagnose",
    "wordpress.repair",
    "wordpress.connect",
    ...GOOGLEADS_READS,
    "googleads.campaign.plan",
    "googleads.campaign.write",
    "googleads.budget.write",
    "googleads.connect",
  ],
  OPERATOR: [
    "organization.read",
    "website.read",
    "website.write",
    "connection.read",
    "tool.execute",
    "task.read",
    "task.execute",
    "wordpress.read",
    "wordpress.diagnose",
    ...GOOGLEADS_READS,
    "googleads.campaign.plan",
  ],
  DEVELOPER: [
    "organization.read",
    "website.read",
    "connection.read",
    "mcp.read",
    "mcp.manage",
    "tool.execute",
    "tool.manage",
    "task.read",
    "task.execute",
    "wordpress.read",
    "wordpress.diagnose",
    ...GOOGLEADS_READS,
  ],
  VIEWER: READ_ONLY,
};

export function permissionsForRole(role: Role): ReadonlySet<Permission> {
  return new Set(ROLE_PERMISSIONS[role]);
}
