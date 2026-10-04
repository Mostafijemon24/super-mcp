# WordPress browser limitations

- The connector does not advertise plugin or theme mutations. Those updates are browser fallbacks only. They do not become available just because a browser profile exists.
- Admin observations use a bounded contract, not a guess at arbitrary wp-admin markup. Plugin, theme, setting, health, and notice rows must be identifiable. If they are not, the operation returns `REQUIRES_INPUT` or `CAPABILITY_NOT_SUPPORTED`. A live WordPress admin theme that does not expose that identity fails closed.
- There is no live WordPress fixture in this repository. Authenticated admin activity is not simulated against a customer site.
- Operation history and the site mutation lock are in process memory. They survive for the life of the gateway process only. Restarting the process drops idempotency keys and in-flight locks.
- Human-action sessions stay open only until the Phase 16 session timeout. There is no supported resume into the update.
- Browser fallback does not log into WordPress by typing a password. A login page is `REAUTH_REQUIRED`.
- Settings reads are the allowlist in `WORDPRESS_BROWSER_OPERATIONS.md`. Everything else on the page is ignored.
- "Update all", install, delete, activation, user management, file editing, SQL, and WP-Cron are out of scope.
- Verification does not retry a failed update and does not clear maintenance mode.
- This phase is WordPress only. It does not add Shopify, Google Ads, Meta Ads, or a general SaaS browser agent.
