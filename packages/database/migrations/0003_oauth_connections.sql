-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Super MCP — 0003 OAuth connections (Phase 9, Google Ads & future API       ║
-- ║ providers)                                                                  ║
-- ║                                                                            ║
-- ║ Adds transient OAuth 2.1 + PKCE authorization state storage. The durable   ║
-- ║ connection + encrypted tokens reuse the existing `connections` +           ║
-- ║ `credential_references` tables (0001); NO parallel connection/token store  ║
-- ║ is created. Provider-specific context (accessible customers, MCC           ║
-- ║ hierarchy, selected customer) lives in `connections.account` JSONB.        ║
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- Transient PKCE/authorization state, keyed by the opaque `state` value.
-- Single-use: the callback consumes the row (DELETE ... RETURNING). Short-lived
-- (expires_at) to bound replay. The code_verifier is a PKCE secret and is never
-- logged or returned to clients.
CREATE TABLE oauth_pending_authorizations (
  state           text PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id     text NOT NULL,
  code_verifier   text NOT NULL,
  redirect_uri    text NOT NULL,
  scopes          text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL
);
CREATE INDEX oauth_pending_expiry_idx ON oauth_pending_authorizations (expires_at);

ALTER TABLE oauth_pending_authorizations ENABLE ROW LEVEL SECURITY;

-- Tenant policy for defense-in-depth. The OAuth callback path runs under the
-- owner role (no principal is available yet at redirect time) and is keyed by
-- the single-use random `state`; dashboard reads run under the tenant context.
CREATE POLICY tenant_isolation ON oauth_pending_authorizations
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE ON oauth_pending_authorizations TO supermcp_app;
