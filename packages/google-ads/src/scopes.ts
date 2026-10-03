/**
 * Google Ads connection scopes (§36).
 *
 * These are CAPABILITY grants recorded on the connection, DISTINCT from internal
 * RBAC permissions (§35) and from the Google OAuth scope (§5). A user may hold
 * the `googleads.budget.write` RBAC permission, but a mutation still fails if the
 * specific connection was not granted the `googleads.budget.write` connection
 * scope. Least-privilege by default: a read-only connection never receives write
 * scopes, and a missing scope produces SCOPE_REQUIRED (never a silent downgrade).
 */
export const GA_SCOPES = {
  ACCOUNT_READ: "googleads.account.read",
  CAMPAIGN_READ: "googleads.campaign.read",
  ADGROUP_READ: "googleads.adgroup.read",
  KEYWORD_READ: "googleads.keyword.read",
  BUDGET_READ: "googleads.budget.read",
  REPORTING_READ: "googleads.reporting.read",
  CAMPAIGN_WRITE: "googleads.campaign.write",
  BUDGET_WRITE: "googleads.budget.write",
} as const;

export type GaScope = (typeof GA_SCOPES)[keyof typeof GA_SCOPES];

/** Scopes granted to a standard full-management connection. */
export const GA_FULL_SCOPES: readonly GaScope[] = [
  GA_SCOPES.ACCOUNT_READ,
  GA_SCOPES.CAMPAIGN_READ,
  GA_SCOPES.ADGROUP_READ,
  GA_SCOPES.KEYWORD_READ,
  GA_SCOPES.BUDGET_READ,
  GA_SCOPES.REPORTING_READ,
  GA_SCOPES.CAMPAIGN_WRITE,
  GA_SCOPES.BUDGET_WRITE,
];

/** Scopes granted to a read-only (observe/report) connection. */
export const GA_READONLY_SCOPES: readonly GaScope[] = [
  GA_SCOPES.ACCOUNT_READ,
  GA_SCOPES.CAMPAIGN_READ,
  GA_SCOPES.ADGROUP_READ,
  GA_SCOPES.KEYWORD_READ,
  GA_SCOPES.BUDGET_READ,
  GA_SCOPES.REPORTING_READ,
];

export const GOOGLE_ADS_PROVIDER_ID = "google-ads";

export const KNOWN_GA_SCOPES: readonly string[] = Object.values(GA_SCOPES);
