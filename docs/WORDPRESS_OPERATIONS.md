# WordPress Vertical — Operations

## Tools (registered dynamically, invoked via the executor)

| Tool | Risk | Permission | Scope | Mutates | Verified |
| --- | --- | --- | --- | --- | --- |
| `wordpress.connection.test` | READ | `wordpress.read` | `wp.site.read` | no | — |
| `wordpress.site.get` | READ | `wordpress.read` | `wp.site.read` | no | — |
| `wordpress.health.check` | READ | `wordpress.read` | `wp.health.read` | no | — |
| `wordpress.diagnose` | LOW | `wordpress.diagnose` | `wp.diagnose` | no | — |
| `wordpress.repair.plan` | LOW | `wordpress.diagnose` | `wp.diagnose` | no | — |
| `wordpress.repair.apply` | HIGH | `wordpress.repair` | `wp.repair` | **yes** | **independent** |
| `wordpress.repair.verify` | READ | `wordpress.diagnose` | `wp.health.read` | no | re-read |

All tools take a target selector: `{ connectionId }` or `{ websiteId }`. The
service never silently guesses a target — ambiguity returns `REQUIRES_INPUT`,
absence returns `CONNECTION_REQUIRED`.

## Allowlisted connector operations

- `site.info` — core site metadata.
- `health.check` — structured, evidence-bearing checks.
- `repair.apply` — one of the allowlisted actions:
  - `flush_rewrite_rules` (fixes broken permalinks)
  - `flush_cache` (clears stale object/page cache)
  - `deactivate_plugin { plugin }` (disables a fatal plugin)

## Diagnosis → plan → repair → verify

1. `diagnose` reads live `health.check` + `site.info` and derives `findings`.
   Each finding records the `checkId` that produced it (evidence-based).
2. `repair.plan` turns automatable findings into approval-gated `steps`; findings
   with no safe automated fix become `manual` guidance.
3. `repair.apply` executes one step (approval required). The executor's `verify`
   hook independently re-reads health and confirms the step's `checkId` now
   `PASS`; otherwise the execution fails `VERIFICATION_FAILED`.
4. `repair.verify` re-confirms an end-state on demand.

## Gateway endpoints

- `POST /connector/v1/pair` — exchange a one-time token for a connector secret.
- `POST /connector/v1/heartbeat` — signed liveness ping from the connector.

Enabled automatically when `DATABASE_URL` and `MASTER_ENCRYPTION_KEY` are set.

## Environment

| Var | Purpose |
| --- | --- |
| `DATABASE_URL` | app (RLS-enforced) Postgres role |
| `MIGRATION_DATABASE_URL` | owner (RLS-bypass) role for migrations + privileged ops |
| `MASTER_ENCRYPTION_KEY` | base64 32-byte KEK for the credential vault |
| `WP_ALLOW_HTTP` | `true` to allow http connector URLs (dev/integration only) |

## Installing the WordPress plugin

1. Copy `connectors/wordpress` into `wp-content/plugins/super-mcp-connector`.
2. Activate it; go to **Settings → Super MCP**.
3. Enter the gateway URL and the one-time pairing code from the dashboard.
4. The plugin exchanges the code for a durable secret and begins heartbeating.
