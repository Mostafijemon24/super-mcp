# Phase 23 — production readiness

Phase 22 commit `60fc7731f15d7c480a1b3d69d5030cddd1b641bd` remains the control-plane baseline. This phase does not add providers, billing, or a new planner.

Decision: **NO-GO**.

A local process on port 8798 answers `/health` and `/ready`. That process is a development gateway started with `node --import tsx`. It is not a supervised production deployment, and authentication is not configured on it.

## Environment

`SUPER_MCP_ENVIRONMENT` is the only environment input. Allowed values are `development`, `test`, `staging`, and `production`. An unset value resolves to `development`. `assertDeployedEnvironment` rejects that default, so a staging or production process must set the variable itself. `NODE_ENV` and the request hostname are not consulted. `docker-compose.yml` sets `NODE_ENV=production` for Node's runtime mode and `SUPER_MCP_ENVIRONMENT=development` because that file is the local stack.

No staging host, staging database, or production database is configured in this repository.

## Dependency decisions

| Advisory | Package | Production path | Decision |
| --- | --- | --- | --- |
| GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c | `sharp` 0.33.5 | Yes. `@super-mcp/media` decodes provider images in the gateway image. | **FIX NOW.** Pinned to `sharp` 0.35.4, the patched release. |
| GHSA-5xrq-8626-4rwp | `vitest` 2.1.9 | No. Root `devDependency`. The issue requires the Vitest UI server to be listening. Tests use `vitest run`. | **MITIGATE.** Production install uses `pnpm install --prod --frozen-lockfile`, which omits Vitest. Do not expose `vitest --ui`. |
| GHSA-fx2h-pf6j-xcff and the other Vite/esbuild advisories | `vite` 5.4.21 via Vitest | No. Dev-server `server.fs.deny` bypass, reached only through Vitest. | **MITIGATE.** Same production exclusion. A Vitest 4 upgrade would be required to clear the remaining dev-server advisories and is not applied here. |

## Recovery

Logical organization snapshots are not WAL archiving and not point-in-time recovery. Production RPO stays the age of the last verified snapshot until a managed Postgres backup with WAL or PITR is provisioned. Migrations are forward-only. Rollback of a schema change is a restore of the pre-migration backup, not a down migration.

Local workstation measurement on PostgreSQL 16.14, Node 24.17.0, and pnpm 11.21.0, taken on 2026-10-05. A scratch database received the current public schema (44 tables) and 100,000 synthetic rows. `pg_database_size` was 34,749,463 bytes. Custom-format `pg_dump` took 110ms and wrote 439,936 bytes. `pg_restore` into an empty database took 499ms and returned all 100,000 rows. That measurement excludes remote backup retrieval, a production-sized dataset, process startup, and readiness. It is not a production RTO. No staging host was available to compare Node, pnpm, PostgreSQL, TLS, pool, KMS, or worker settings.

## What blocks go-live

- No production PostgreSQL, TLS, pooling, or backup job has been provisioned.
- No staging environment exists, so provider smoke tests and a two-worker staging deploy were not run.
- Production credentials are not configured. None were requested or printed.
- Live GitHub, AWS, WordPress, Google Ads, Meta Ads, Cloudflare, media, external MCP, and browser validation were not activated.
- No controlled production mutation was performed.
- The container image was not published, and no image digest exists.
- Production dashboards and the alert list in the go-live checklist are not connected to a monitoring system.
- KMS is still `LocalSecretKeyProvider`. A production `SecretKeyProvider` is not configured.
