# WordPress browser operations

Typed WordPress Admin operations. There is no `wordpress.browser.doAnything`, no caller script, and no caller CSS selector.

The caller passes `connectionId`. Super MCP loads that organization's WordPress connection, reads the paired `siteUrl`, and builds the admin URL from that origin. `adminUrl`, `siteUrl`, `url`, `script`, `selector`, and `css` on the tool input are rejected.

## Tools

| Tool | Mode | Risk |
| --- | --- | --- |
| `wordpress.browser.connection.test` | API `site.info` when advertised, otherwise admin discovery | read |
| `wordpress.browser.dashboard.read` | browser | read |
| `wordpress.browser.plugins.list` | browser | read |
| `wordpress.browser.plugins.inspect` | browser, one slug | read |
| `wordpress.browser.plugins.update` | browser, one slug | high, approval |
| `wordpress.browser.themes.list` | browser | read |
| `wordpress.browser.themes.inspect` | browser, one slug | read |
| `wordpress.browser.themes.update` | browser, one slug | high, approval |
| `wordpress.browser.settings.read` | browser, allowlist only | read |
| `wordpress.browser.site.health.read` | API `health.check` when advertised, otherwise a bounded summary | read |
| `wordpress.browser.operation.verify` | re-read; API preferred | read |

All of these go through `ToolExecutor`: resolve, authorize, policy, connection, scope, approval, execute, audit.

## Site binding

```
connectionId → WordPress connection → canonical site URL → https origin → /wp-admin/...
```

The browser profile for the session allows that exact origin and nothing else. A session opened for one connection cannot be reused for another connection, even in the same organization. Another tenant's connection or session is `NOT_FOUND`.

Sessions are ephemeral. The operation creates a Phase 16 browser session, navigates, reads or updates, verifies, and closes it. A `BROWSER_HUMAN_ACTION_REQUIRED` result leaves the session open until the Phase 16 idle and lifetime limits. It is not resumed automatically.

## Routes

Only these paths are constructed, always under the connection origin:

- `/wp-admin/`
- `/wp-admin/plugins.php`
- `/wp-admin/themes.php`
- `/wp-admin/options-general.php`
- `/wp-admin/site-health.php`

Landing on the plugin editor, theme editor, plugin or theme install screens, user screens, or phpMyAdmin is `CAPABILITY_NOT_SUPPORTED`. The operation does not interact with those pages.
