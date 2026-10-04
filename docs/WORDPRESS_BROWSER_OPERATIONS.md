# WordPress browser operation records

Each call records an operation:

- `operationId`, `organizationId`, `connectionId`
- `operation` (the tool id)
- `executionMode`
- `state` and the `states` trail
- `target` slug for inspect and update
- `verification` provider
- `failureCode` when the call fails

States used: `PLANNED`, `API_SELECTED`, `BROWSER_SELECTED`, `APPROVED`, `EXECUTING`, `VERIFYING`, `COMPLETED`, `VERIFICATION_FAILED`, `BLOCKED`, `FAILED`, `HUMAN_ACTION_REQUIRED`, `APPROVAL_REQUIRED`.

Records live in the gateway process, next to Phase 16 browser sessions. They do not contain cookies, passwords, nonces, or page HTML. No database migration is added in this phase. A later phase can persist the same fields under RLS if operation history must survive a restart.

`wordpress.browser.operation.verify` loads the record for the caller's organization only. It does not click Update. When the connection can call `health.check`, verification uses the connector. Otherwise it opens a new ephemeral session and re-reads the plugin or theme row.

## Plugin and theme updates

Preflight, before the click:

- the connection belongs to the organization
- the origin matches the connection and the global browser policy
- the admin page is WordPress and is not a login, challenge, or denial
- exactly one row matches the slug; zero is `NOT_FOUND`, two or more is `REQUIRES_INPUT`
- the current version matches the approval
- the update control's accessible name is exactly `Update plugin <slug>` or `Update theme <slug>`
- no other mutation holds the site lock

If WordPress reports the target is not updateable, the operation completes with `verificationState: NO_UPDATE_REQUIRED` and does not click.

The click goes through Phase 16 `BrowserService.click` with an internal element ref. The caller never supplies coordinates or a selector. After the click, the service reads the page again. The click's own success flag is not the operation result.

Theme update does not activate the theme. If the active flag changes, the result is `VERIFICATION_FAILED`.

## Settings

`wordpress.browser.settings.read` returns only:

- `blogname`
- `blogdescription`
- `timezone_string`
- `WPLANG`
- `permalink_structure`

Keys that look like passwords, secrets, salts, tokens, or mail settings are dropped even if they appear on the page. There is no settings update tool.

## Not implemented

Plugin or theme install, plugin or theme delete, theme activation, user administration, password reset, the theme or plugin file editor, PHP editing, database administration, WP-Cron, and "update all plugins" are not registered. Calling those ids returns `CAPABILITY_NOT_SUPPORTED`.
