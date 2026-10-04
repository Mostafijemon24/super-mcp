-- Phase 19 — external MCP federation.
-- Credentials stay in the vault. These tables store identity and review state only.

CREATE TABLE mcp_federation_servers (
  id                          text PRIMARY KEY,
  organization_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  display_name                text NOT NULL,
  endpoint                    text NOT NULL,
  transport                   text NOT NULL,
  negotiated_protocol_version text,
  server_name                 text,
  server_version              text,
  instructions                text,
  fingerprint                 text NOT NULL,
  trust_level                 text NOT NULL,
  status                      text NOT NULL,
  enabled                     boolean NOT NULL DEFAULT false,
  trusted_issuer              text,
  granted_scopes              text[] NOT NULL DEFAULT '{}',
  required_scopes             text[] NOT NULL DEFAULT '{}',
  credential_ref              text,
  auth_required               boolean NOT NULL DEFAULT false,
  credential_expired          boolean NOT NULL DEFAULT false,
  circuit                     text NOT NULL,
  failure_count               integer NOT NULL DEFAULT 0,
  circuit_opened_at           timestamptz,
  created_at                  timestamptz NOT NULL,
  updated_at                  timestamptz NOT NULL,
  last_discovered_at          timestamptz
);

CREATE INDEX mcp_federation_servers_org_idx ON mcp_federation_servers (organization_id, created_at DESC);

CREATE TABLE mcp_federation_tools (
  id                text PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  server_id         text NOT NULL REFERENCES mcp_federation_servers(id) ON DELETE CASCADE,
  external_name     text NOT NULL,
  registry_id       text NOT NULL,
  description       text NOT NULL,
  description_hash  text NOT NULL,
  schema_hash       text NOT NULL,
  schema            jsonb NOT NULL,
  risk              text NOT NULL,
  mutation          boolean NOT NULL,
  status            text NOT NULL,
  enabled           boolean NOT NULL DEFAULT false,
  annotations       jsonb NOT NULL DEFAULT '{}',
  source            text NOT NULL,
  discovered_at     timestamptz NOT NULL,
  updated_at        timestamptz NOT NULL
);

CREATE INDEX mcp_federation_tools_org_idx ON mcp_federation_tools (organization_id, server_id);

CREATE TABLE mcp_federation_tasks (
  id                text PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  server_id         text NOT NULL,
  external_tool_id  text NOT NULL,
  remote_task_id    text NOT NULL
);

CREATE INDEX mcp_federation_tasks_org_idx ON mcp_federation_tasks (organization_id);

ALTER TABLE mcp_federation_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_federation_tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE mcp_federation_tasks ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON mcp_federation_servers
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

CREATE POLICY tenant_isolation ON mcp_federation_tools
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

CREATE POLICY tenant_isolation ON mcp_federation_tasks
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_federation_servers TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_federation_tools TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_federation_tasks TO supermcp_app;
