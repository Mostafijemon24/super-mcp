/**
 * Meta Ads connection scopes (§35).
 *
 * These are CAPABILITY grants recorded on the connection, DISTINCT from internal
 * RBAC permissions (§34) and from the Meta OAuth scopes (§33). A user may hold the
 * `metaads.budget.write` RBAC permission, but a mutation still fails if the
 * specific connection was not granted the `metaads.budget.write` connection scope.
 * Least-privilege by default: a read-only connection never receives write scopes,
 * and a missing scope produces SCOPE_REQUIRED (never a silent downgrade).
 */
export const META_SCOPES = {
  BUSINESS_READ: "metaads.business.read",
  ACCOUNT_READ: "metaads.account.read",
  CAMPAIGN_READ: "metaads.campaign.read",
  ADSET_READ: "metaads.adset.read",
  AD_READ: "metaads.ad.read",
  INSIGHTS_READ: "metaads.insights.read",
  CAMPAIGN_WRITE: "metaads.campaign.write",
  ADSET_WRITE: "metaads.adset.write",
  BUDGET_WRITE: "metaads.budget.write",
} as const;

export type MetaScope = (typeof META_SCOPES)[keyof typeof META_SCOPES];

/** Scopes granted to a standard full-management connection. */
export const META_FULL_SCOPES: readonly MetaScope[] = [
  META_SCOPES.BUSINESS_READ,
  META_SCOPES.ACCOUNT_READ,
  META_SCOPES.CAMPAIGN_READ,
  META_SCOPES.ADSET_READ,
  META_SCOPES.AD_READ,
  META_SCOPES.INSIGHTS_READ,
  META_SCOPES.CAMPAIGN_WRITE,
  META_SCOPES.ADSET_WRITE,
  META_SCOPES.BUDGET_WRITE,
];

/** Scopes granted to a read-only (observe/report) connection. */
export const META_READONLY_SCOPES: readonly MetaScope[] = [
  META_SCOPES.BUSINESS_READ,
  META_SCOPES.ACCOUNT_READ,
  META_SCOPES.CAMPAIGN_READ,
  META_SCOPES.ADSET_READ,
  META_SCOPES.AD_READ,
  META_SCOPES.INSIGHTS_READ,
];

export const META_ADS_PROVIDER_ID = "meta-ads";

export const KNOWN_META_SCOPES: readonly string[] = Object.values(META_SCOPES);
