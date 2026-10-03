-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ Super MCP — 0002: WordPress connector pairing + connector metadata (§8)     ║
-- ║                                                                            ║
-- ║ Adds the pairing_sessions table (short-lived, single-use, hashed-at-rest   ║
-- ║ tokens) and connector bookkeeping columns on connections. Pairing tokens   ║
-- ║ are NEVER stored in plaintext — only a sha256 hash is persisted, and the    ║
-- ║ row is org-bound so a leaked token cannot cross tenants.                    ║
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- ── Connector bookkeeping on connections ──────────────────────────────────────
ALTER TABLE connections
  ADD COLUMN IF NOT EXISTS connector_version  text,
  ADD COLUMN IF NOT EXISTS last_heartbeat     timestamptz,
  ADD COLUMN IF NOT EXISTS failed_auth_count  integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS paired_at          timestamptz;

-- ── Pairing sessions ──────────────────────────────────────────────────────────
-- A pairing session is created by an authenticated dashboard user, then consumed
-- exactly once by the WordPress connector presenting the one-time token. The
-- token itself never touches the database; only its sha256 hash does.
CREATE TABLE pairing_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  website_id      uuid REFERENCES websites(id) ON DELETE CASCADE,
  connection_id   uuid REFERENCES connections(id) ON DELETE SET NULL,
  site_url        text NOT NULL,
  token_hash      text NOT NULL,
  status          text NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING','CONSUMED','EXPIRED','REVOKED')),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at      timestamptz NOT NULL,
  consumed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- Unique hash: the token is the credential; a hash collision/reuse is rejected.
CREATE UNIQUE INDEX pairing_sessions_token_hash_key ON pairing_sessions (token_hash);
CREATE INDEX pairing_sessions_org_idx ON pairing_sessions (organization_id, status);

ALTER TABLE pairing_sessions ENABLE ROW LEVEL SECURITY;

-- Dashboard reads/creates are tenant-scoped via RLS. The consume path runs on the
-- OWNER connection (RLS-bypass) keyed by token_hash, because the connector has no
-- authenticated principal — the one-time token itself is the proof of possession.
CREATE POLICY tenant_isolation ON pairing_sessions
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE ON pairing_sessions TO supermcp_app;
