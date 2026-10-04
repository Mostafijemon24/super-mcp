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
  // SEO Intelligence vertical (Phase 10, §37). All read/analysis permissions are
  // non-mutating; `seo.action.plan` gates (read-only) action planning;
  // `seo.connect` gates connecting external SEO data sources (Search Console).
  // There is NO single `seo.admin` — least privilege by capability.
  "seo.website.read",
  "seo.audit.read",
  "seo.page.read",
  "seo.technical.read",
  "seo.meta.read",
  "seo.indexation.read",
  "seo.sitemap.read",
  "seo.robots.read",
  "seo.structured_data.read",
  "seo.internal_links.read",
  "seo.performance.read",
  "seo.search_console.read",
  "seo.action.plan",
  "seo.connect",
  // Meta Ads vertical (Phase 11, §34). Read permissions are non-mutating;
  // `*.write` gate state-changing mutations; `campaign.plan` gates (read-only)
  // planning; `connect` gates OAuth connection provisioning. There is NO single
  // `metaads.admin` — least privilege by resource + verb.
  "metaads.business.read",
  "metaads.account.read",
  "metaads.campaign.read",
  "metaads.adset.read",
  "metaads.ad.read",
  "metaads.insights.read",
  "metaads.campaign.plan",
  "metaads.campaign.write",
  "metaads.adset.write",
  "metaads.budget.write",
  "metaads.connect",
  // GitHub & Developer Operations vertical (Phase 12, §35). Read permissions are
  // non-mutating; `*.write` gate state-changing mutations; `pull_requests.merge`
  // and `actions.rerun` gate the highest-risk developer operations; `connect`
  // gates GitHub App installation provisioning. There is NO single `github.admin`
  // — least privilege by resource + verb.
  "github.connection.read",
  "github.accounts.read",
  "github.organizations.read",
  "github.repositories.read",
  "github.repository.read",
  "github.branches.read",
  "github.commits.read",
  "github.issues.read",
  "github.issues.write",
  "github.pull_requests.read",
  "github.pull_requests.write",
  "github.pull_requests.merge",
  "github.checks.read",
  "github.actions.read",
  "github.actions.rerun",
  "github.deployments.read",
  "github.releases.read",
  "github.files.read",
  "github.files.write",
  "github.connect",
  // Cloud & DevOps foundation (Phase 13). Read permissions only — this phase
  // does not mutate infrastructure. There is NO `cloud.admin`, `aws.admin`, or
  // `cloudflare.admin`. `connect` gates connection provisioning.
  "aws.connection.read",
  "aws.accounts.read",
  "aws.ec2.read",
  "aws.ecs.read",
  "aws.ecr.read",
  "aws.s3.read",
  "aws.cloudwatch.read",
  "aws.route53.read",
  "aws.cloudformation.read",
  "aws.health.read",
  "aws.connect",
  "cloudflare.connection.read",
  "cloudflare.accounts.read",
  "cloudflare.zones.read",
  "cloudflare.dns.read",
  "cloudflare.workers.read",
  "cloudflare.r2.read",
  "cloudflare.ssl.read",
  "cloudflare.health.read",
  "cloudflare.connect",
  // Verified ECS deployment (Phase 14). There is no deployment.admin.
  // execute is withheld from OPERATOR, DEVELOPER, and VIEWER.
  "deployment.binding.read",
  "deployment.binding.create",
  "deployment.binding.update",
  "deployment.plan",
  "deployment.execute",
  "deployment.rollback",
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
  "seo.website.read",
  "seo.audit.read",
  "seo.page.read",
  "seo.technical.read",
  "seo.meta.read",
  "seo.indexation.read",
  "seo.sitemap.read",
  "seo.robots.read",
  "seo.structured_data.read",
  "seo.internal_links.read",
  "seo.performance.read",
  "seo.search_console.read",
  "metaads.business.read",
  "metaads.account.read",
  "metaads.campaign.read",
  "metaads.adset.read",
  "metaads.ad.read",
  "metaads.insights.read",
  "github.connection.read",
  "github.accounts.read",
  "github.organizations.read",
  "github.repositories.read",
  "github.repository.read",
  "github.branches.read",
  "github.commits.read",
  "github.issues.read",
  "github.pull_requests.read",
  "github.checks.read",
  "github.actions.read",
  "github.deployments.read",
  "github.releases.read",
  "github.files.read",
  ...[
    "aws.connection.read",
    "aws.accounts.read",
    "aws.ec2.read",
    "aws.ecs.read",
    "aws.ecr.read",
    "aws.s3.read",
    "aws.cloudwatch.read",
    "aws.route53.read",
    "aws.cloudformation.read",
    "aws.health.read",
    "cloudflare.connection.read",
    "cloudflare.accounts.read",
    "cloudflare.zones.read",
    "cloudflare.dns.read",
    "cloudflare.workers.read",
    "cloudflare.r2.read",
    "cloudflare.ssl.read",
    "cloudflare.health.read",
    "deployment.binding.read",
  ] as const,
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

/** All SEO read/analysis permissions (reused across several roles). */
const SEO_READS: readonly Permission[] = [
  "seo.website.read",
  "seo.audit.read",
  "seo.page.read",
  "seo.technical.read",
  "seo.meta.read",
  "seo.indexation.read",
  "seo.sitemap.read",
  "seo.robots.read",
  "seo.structured_data.read",
  "seo.internal_links.read",
  "seo.performance.read",
  "seo.search_console.read",
];

/** All Meta Ads read permissions (reused across several roles). */
const METAADS_READS: readonly Permission[] = [
  "metaads.business.read",
  "metaads.account.read",
  "metaads.campaign.read",
  "metaads.adset.read",
  "metaads.ad.read",
  "metaads.insights.read",
];

/** All AWS read permissions (Phase 13 — no write permissions exist yet). */
const AWS_READS: readonly Permission[] = [
  "aws.connection.read",
  "aws.accounts.read",
  "aws.ec2.read",
  "aws.ecs.read",
  "aws.ecr.read",
  "aws.s3.read",
  "aws.cloudwatch.read",
  "aws.route53.read",
  "aws.cloudformation.read",
  "aws.health.read",
];

/** All Cloudflare read permissions (Phase 13 — no write permissions exist yet). */
const CLOUDFLARE_READS: readonly Permission[] = [
  "cloudflare.connection.read",
  "cloudflare.accounts.read",
  "cloudflare.zones.read",
  "cloudflare.dns.read",
  "cloudflare.workers.read",
  "cloudflare.r2.read",
  "cloudflare.ssl.read",
  "cloudflare.health.read",
];

/** All GitHub read permissions (reused across several roles). */
const GITHUB_READS: readonly Permission[] = [
  "github.connection.read",
  "github.accounts.read",
  "github.organizations.read",
  "github.repositories.read",
  "github.repository.read",
  "github.branches.read",
  "github.commits.read",
  "github.issues.read",
  "github.pull_requests.read",
  "github.checks.read",
  "github.actions.read",
  "github.deployments.read",
  "github.releases.read",
  "github.files.read",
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
    ...SEO_READS,
    "seo.action.plan",
    "seo.connect",
    ...METAADS_READS,
    "metaads.campaign.plan",
    "metaads.campaign.write",
    "metaads.adset.write",
    "metaads.budget.write",
    "metaads.connect",
    ...GITHUB_READS,
    "github.issues.write",
    "github.pull_requests.write",
    "github.pull_requests.merge",
    "github.actions.rerun",
    "github.files.write",
    "github.connect",
    ...AWS_READS,
    "aws.connect",
    ...CLOUDFLARE_READS,
    "cloudflare.connect",
    "deployment.binding.read",
    "deployment.binding.create",
    "deployment.binding.update",
    "deployment.plan",
    "deployment.execute",
    "deployment.rollback",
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
    ...SEO_READS,
    "seo.action.plan",
    ...METAADS_READS,
    "metaads.campaign.plan",
    ...GITHUB_READS,
    "github.issues.write",
    "github.pull_requests.write",
    "github.files.write",
    ...AWS_READS,
    ...CLOUDFLARE_READS,
    "deployment.binding.read",
    "deployment.plan",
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
    ...SEO_READS,
    ...METAADS_READS,
    ...GITHUB_READS,
    "github.issues.write",
    "github.pull_requests.write",
    "github.pull_requests.merge",
    "github.actions.rerun",
    "github.files.write",
    "github.connect",
    ...AWS_READS,
    "aws.connect",
    ...CLOUDFLARE_READS,
    "cloudflare.connect",
    "deployment.binding.read",
    "deployment.plan",
  ],
  VIEWER: READ_ONLY,
};

export function permissionsForRole(role: Role): ReadonlySet<Permission> {
  return new Set(ROLE_PERMISSIONS[role]);
}
