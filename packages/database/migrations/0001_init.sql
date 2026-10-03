-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Super MCP — 0001 init: tenant schema + Row-Level Security                  ║
-- ║                                                                            ║
-- ║ Security model (§6–8): tenant isolation is enforced by PostgreSQL RLS, not ║
-- ║ by application WHERE clauses alone. The app connects as a NON-OWNER role   ║
-- ║ (supermcp_app) so RLS policies apply; the owner role (which runs this      ║
-- ║ migration) bypasses RLS for DDL + seeding only.                            ║
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- ── Tenant-context accessors (read transaction-local GUCs set via set_config) ──
CREATE OR REPLACE FUNCTION app_current_org() RETURNS uuid
  LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('app.current_organization_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
  LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid
$$;

-- ── Identity tables ───────────────────────────────────────────────────────────
CREATE TABLE users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email        text NOT NULL,
  display_name text,
  status       text NOT NULL DEFAULT 'ACTIVE',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE organizations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN
                    ('OWNER','ADMIN','MANAGER','OPERATOR','DEVELOPER','VIEWER')),
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN
                    ('ACTIVE','INVITED','SUSPENDED','REMOVED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);
CREATE INDEX memberships_org_idx ON memberships (organization_id);

-- ── Global (non-tenant) catalogs ──────────────────────────────────────────────
CREATE TABLE providers (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  category   text NOT NULL,
  status     text NOT NULL DEFAULT 'HEALTHY',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tool_catalog (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  version     text NOT NULL DEFAULT '1.0.0',
  category    text NOT NULL,
  risk        text NOT NULL DEFAULT 'READ',
  status      text NOT NULL DEFAULT 'ACTIVE',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ── Tenant-owned tables (all carry organization_id) ───────────────────────────
CREATE TABLE projects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE websites (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_id      uuid REFERENCES projects(id) ON DELETE SET NULL,
  url             text NOT NULL,
  name            text,
  status          text NOT NULL DEFAULT 'ACTIVE',
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, url)
);

CREATE TABLE connections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id          uuid REFERENCES users(id) ON DELETE SET NULL,
  provider_id      text NOT NULL,
  status           text NOT NULL DEFAULT 'NOT_CONNECTED',
  account          jsonb,
  scopes           text[] NOT NULL DEFAULT '{}',
  credential_id    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  last_verified_at timestamptz,
  last_error       text
);
CREATE INDEX connections_org_provider_idx ON connections (organization_id, provider_id);

CREATE TABLE credential_references (
  id              text PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ref             text NOT NULL,
  envelope        jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  rotated_at      timestamptz
);

CREATE TABLE mcp_servers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            text NOT NULL,
  url             text NOT NULL,
  status          text NOT NULL DEFAULT 'DISABLED',
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provider_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id         text NOT NULL,
  external_account_id text NOT NULL,
  display_name        text,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'QUEUED',
  command         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE executions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  task_id         uuid REFERENCES tasks(id) ON DELETE CASCADE,
  tool_id         text NOT NULL,
  provider_id     text,
  status          text NOT NULL DEFAULT 'RUNNING',
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  duration_ms     integer
);

CREATE TABLE approvals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  execution_id    uuid REFERENCES executions(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'PENDING',
  decided_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE artifacts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  task_id         uuid REFERENCES tasks(id) ON DELETE SET NULL,
  type            text NOT NULL,
  storage_key     text NOT NULL,
  checksum        text,
  size_bytes      bigint,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  resource        text NOT NULL,
  resource_id     text,
  action          text NOT NULL,
  result          text NOT NULL,
  risk            text,
  request_id      text,
  details         jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_org_idx ON audit_logs (organization_id, created_at);

CREATE TABLE organization_tool_policies (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  allowed_tools   text[],                 -- NULL = all allowed
  denied_tools    text[] NOT NULL DEFAULT '{}',
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  plan            text NOT NULL DEFAULT 'FREE'
                    CHECK (plan IN ('FREE','PRO','BUSINESS','AGENCY','ENTERPRISE')),
  status          text NOT NULL DEFAULT 'ACTIVE',
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE entitlements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key             text NOT NULL,
  limit_value     bigint,
  UNIQUE (organization_id, key)
);

CREATE TABLE usage_records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  metric          text NOT NULL,
  quantity        bigint NOT NULL DEFAULT 0,
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_org_metric_idx ON usage_records (organization_id, metric);

-- ── Enable Row-Level Security ─────────────────────────────────────────────────
ALTER TABLE users                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations              ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships                ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE websites                   ENABLE ROW LEVEL SECURITY;
ALTER TABLE connections                ENABLE ROW LEVEL SECURITY;
ALTER TABLE credential_references      ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_servers                ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_accounts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE executions                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE approvals                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE artifacts                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_tool_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions              ENABLE ROW LEVEL SECURITY;
ALTER TABLE entitlements               ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_records              ENABLE ROW LEVEL SECURITY;

-- ── Identity policies ─────────────────────────────────────────────────────────
CREATE POLICY users_self_or_comember ON users
  USING (id = app_current_user()
         OR id IN (SELECT user_id FROM memberships WHERE organization_id = app_current_org()))
  WITH CHECK (id = app_current_user());

CREATE POLICY orgs_member ON organizations
  USING (id = app_current_org()
         OR id IN (SELECT organization_id FROM memberships WHERE user_id = app_current_user()))
  WITH CHECK (id = app_current_org());

CREATE POLICY memberships_scope ON memberships
  USING (user_id = app_current_user() OR organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

-- ── Org-scoped tenant policies (generated) ────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'projects','websites','connections','credential_references','mcp_servers',
    'provider_accounts','tasks','executions','approvals','artifacts','audit_logs',
    'organization_tool_policies','subscriptions','entitlements','usage_records'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I ' ||
      'USING (organization_id = app_current_org()) ' ||
      'WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END $$;

-- ── Grants for the non-privileged app role ────────────────────────────────────
GRANT EXECUTE ON FUNCTION app_current_org() TO supermcp_app;
GRANT EXECUTE ON FUNCTION app_current_user() TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO supermcp_app;
GRANT SELECT ON providers, tool_catalog TO supermcp_app;
-- Audit history is append-only for the app role (§20).
REVOKE UPDATE, DELETE ON audit_logs FROM supermcp_app;
