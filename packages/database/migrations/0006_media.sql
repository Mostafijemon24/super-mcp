-- Phase 18 — durable media jobs and artifacts.
-- Bytes stay in the tenant row. There is no public object URL.

CREATE TABLE media_connections (
  id              text PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE media_jobs (
  id                   text PRIMARY KEY,
  organization_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id             uuid NOT NULL REFERENCES users(id),
  capability           text NOT NULL,
  provider_id          text NOT NULL,
  fallback_provider_id text,
  fallback_reason      text,
  provider_job_id      text,
  model                text NOT NULL,
  state                text NOT NULL,
  prompt_hash          text NOT NULL,
  fingerprint          text NOT NULL,
  size                 text NOT NULL,
  quality              text NOT NULL,
  format               text NOT NULL,
  background           text NOT NULL,
  output_count         integer NOT NULL CHECK (output_count >= 1),
  estimated_cost_minor bigint NOT NULL CHECK (estimated_cost_minor >= 0),
  actual_cost_minor    bigint,
  approval_id          text,
  idempotency_key      text,
  policy_version       text NOT NULL,
  failure_code         text,
  anomaly              text,
  polls                integer NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL,
  updated_at           timestamptz NOT NULL,
  expires_at           timestamptz NOT NULL
);

CREATE UNIQUE INDEX media_jobs_idempotency_idx
  ON media_jobs (organization_id, capability, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX media_jobs_org_idx ON media_jobs (organization_id, created_at DESC);
CREATE INDEX media_jobs_fingerprint_idx ON media_jobs (organization_id, fingerprint);

CREATE TABLE media_objects (
  storage_key     text PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  body            bytea NOT NULL
);

CREATE TABLE media_artifacts (
  id                  text PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_id              text NOT NULL REFERENCES media_jobs(id) ON DELETE CASCADE,
  source_artifact_id  text REFERENCES media_artifacts(id),
  media_type          text NOT NULL,
  mime_type           text NOT NULL,
  width               integer NOT NULL CHECK (width > 0),
  height              integer NOT NULL CHECK (height > 0),
  size_bytes          bigint NOT NULL CHECK (size_bytes >= 0),
  checksum            text NOT NULL,
  storage_key         text NOT NULL REFERENCES media_objects(storage_key),
  verification_state  text NOT NULL,
  created_at          timestamptz NOT NULL,
  expires_at          timestamptz NOT NULL
);

CREATE INDEX media_artifacts_org_idx ON media_artifacts (organization_id, job_id);

ALTER TABLE media_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_jobs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_objects     ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_artifacts   ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON media_connections
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

CREATE POLICY tenant_isolation ON media_jobs
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

CREATE POLICY tenant_isolation ON media_objects
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

CREATE POLICY tenant_isolation ON media_artifacts
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE ON media_connections TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON media_jobs TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON media_objects TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON media_artifacts TO supermcp_app;
