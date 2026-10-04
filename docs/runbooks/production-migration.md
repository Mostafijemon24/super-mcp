# Production migration

Migrations in `packages/database/migrations` are forward-only. `schema_migrations.id` is the filename. Do not edit a file after it has been applied. There is no down migration. A failed or unwanted schema change is recovered by restoring the backup taken in the precheck, not by reversing SQL in place.

## Precheck

1. Confirm `SUPER_MCP_ENVIRONMENT` is `staging` for the rehearsal and `production` only for the later window.
2. Confirm the target database is the one named for that environment. Staging must not use the production database, production ad accounts, or production WordPress sites.
3. Record `schema_migrations` and the git commit of the artifact.
4. Take a restorable backup and prove it can be read before applying SQL. A command that exits 0 is not enough.
5. Stop writers if the migration takes locks that exceed the 5 second `lock_timeout`.

## Apply

Run `runMigrations` as the owner role (`MIGRATION_DATABASE_URL`). Each file runs in its own transaction. The app role is `supermcp_app`.

## Verify

1. New filenames appear in `schema_migrations`.
2. The process starts and `/ready` reports the database dependency.
3. RLS still hides one organization's executions, audit, and recovery from another.
4. Indexes used by queue claim still show an index scan in `EXPLAIN`.

## Recovery

If verification fails, stop the new processes and restore the precheck backup into the same environment. Then run the readiness and RLS checks again. Do not invent a schema rollback that the migration files do not contain.
