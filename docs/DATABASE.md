# Database & Tenant Isolation (Phase 6)

## DB-layer decision (§2)

Super MCP uses **PostgreSQL** accessed through **`pg` (node-postgres) with
hand-authored SQL migrations** — deliberately **not** an ORM.

Rationale: the tenant-isolation model depends on PostgreSQL features that ORMs
abstract away or make awkward:

- **Row-Level Security (RLS)** policies (§7).
- **Transaction-local GUCs** set via `set_config(..., is_local => true)` to carry
  tenant context into those policies (§6).
- **Role separation** between a non-privileged app role and an RLS-bypassing
  owner role (§9).

Raw SQL keeps these first-class and auditable. This decision is revisited if a
higher-level layer can preserve the same guarantees.

## Roles (§9)

| Role | Privilege | Used by |
| --- | --- | --- |
| `supermcp_app` | non-owner, **RLS enforced**, append-only on `audit_logs` | all request / tool / worker traffic (`DATABASE_URL`) |
| `supermcp_owner` | table owner, **bypasses RLS** | migrations + seed only (`MIGRATION_DATABASE_URL`) |

The owner role is never used for tool execution.

## Tenant context (§5, §6)

`Database.withTenant({ userId, organizationId }, fn)` opens a transaction and sets
two transaction-local GUCs before running `fn`:

```sql
BEGIN;
SELECT set_config('app.current_user_id', $1, true);          -- is_local = true
SELECT set_config('app.current_organization_id', $2, true);
-- ... queries run here, confined by RLS ...
COMMIT;  -- or ROLLBACK
```

RLS policies read these via `app_current_org()` / `app_current_user()`. **With no
context set, every tenant table returns zero rows** — secure by default.

## The membership gate (§5, §15) — critical

RLS enforces org-scoping, but the *assignment* of `organizationId` to a context
must itself be gated. `MembershipRepository.requireContext(userId, orgId)` verifies
an **active** membership before any `withTenant` call and returns the user's role.
An `organizationId` supplied by a tool call is never trusted directly (RULE 8).

```
token → subject → requireContext(user, org) → {role} → TenantContext → withTenant → RLS
```

## Schema (§3)

Identity: `users`, `organizations`, `memberships`.
Tenant-owned (all carry `organization_id`, all RLS-enabled): `projects`,
`websites`, `connections`, `credential_references`, `mcp_servers`,
`provider_accounts`, `tasks`, `executions`, `approvals`, `artifacts`,
`audit_logs`, `organization_tool_policies`, `subscriptions`, `entitlements`,
`usage_records`.
Global (no RLS): `providers`, `tool_catalog`.

Constraints (§19): foreign keys with `ON DELETE` behavior, unique constraints
(e.g. `(organization_id, url)`), `CHECK` constraints on roles/plans/statuses, and
indexes on `organization_id` + hot columns.

## Commands

```bash
# Env: DATABASE_URL (app role) + MIGRATION_DATABASE_URL (owner role)
pnpm --filter @super-mcp/database run migrate   # forward-only SQL migrations
pnpm --filter @super-mcp/database run seed       # Org A / Org B dev fixtures (no real creds)
```

## Verification (§10, §24, §29)

`packages/database/src/tenant-isolation.test.ts` runs against a **real Postgres**
(skipped gracefully if none is reachable) and asserts the isolation matrix:

| Check | Result |
| --- | --- |
| no-context query | 0 rows |
| cross-tenant list | each org sees only its own |
| IDOR (read/update/delete B by id as A) | denied / 0 rows |
| enumeration | A's list never contains B's ids |
| `WITH CHECK` (A inserts row tagged org B) | rejected |
| connections / tasks cross-tenant | isolated |
| worker fetch-by-id in wrong org | invisible |
| audit logs | tenant-isolated + append-only (UPDATE/DELETE denied for app role) |
| org switching | gated on active membership |

All 9 pass locally against PostgreSQL 16.
