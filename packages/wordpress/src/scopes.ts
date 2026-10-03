/**
 * WordPress connector scopes (§42).
 *
 * These are capability grants negotiated at pairing time and stored on the
 * connection. They are DISTINCT from internal RBAC permissions: a user may hold
 * the `wordpress.repair` permission, but a repair still fails if the specific
 * connection was not paired with the `wp.repair` scope. Least-privilege by
 * default — a read-only pairing never receives `wp.repair`.
 */
export const WP_SCOPES = {
  SITE_READ: "wp.site.read",
  HEALTH_READ: "wp.health.read",
  DIAGNOSE: "wp.diagnose",
  REPAIR: "wp.repair",
} as const;

export type WpScope = (typeof WP_SCOPES)[keyof typeof WP_SCOPES];

/** Scopes granted to a standard full-management pairing. */
export const WP_FULL_SCOPES: readonly WpScope[] = [
  WP_SCOPES.SITE_READ,
  WP_SCOPES.HEALTH_READ,
  WP_SCOPES.DIAGNOSE,
  WP_SCOPES.REPAIR,
];

/** Scopes granted to a read-only (observe) pairing. */
export const WP_READONLY_SCOPES: readonly WpScope[] = [
  WP_SCOPES.SITE_READ,
  WP_SCOPES.HEALTH_READ,
  WP_SCOPES.DIAGNOSE,
];

export const WORDPRESS_PROVIDER_ID = "wordpress";
