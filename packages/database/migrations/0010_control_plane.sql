-- Phase 22 — durable execution queue, leases, locks, audit, and usage.
-- Postgres is the queue. No Redis, Kafka, or SQS table lives here.
-- Worker heartbeats are per organization so this migration has no system-global tenant table.

CREATE TABLE control_executions (
  id                       text PRIMARY KEY,
  organization_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id                  text,
  step_id                  text,
  request_id               text NOT NULL,
  actor_id                 text NOT NULL,
  capability_id            text NOT NULL,
  provider                 text NOT NULL,
  connection_id            text,
  operation                text NOT NULL,
  target_key               text NOT NULL,
  target_binding           text NOT NULL,
  idempotency_key          text NOT NULL,
  idempotency_expires_at   timestamptz NOT NULL,
  state                    text NOT NULL,
  lease_owner              text,
  lease_expires_at         timestamptz,
  fencing_token            bigint NOT NULL,
  attempt                  integer NOT NULL,
  max_attempts             integer NOT NULL,
  queued_at                timestamptz NOT NULL,
  started_at               timestamptz,
  completed_at             timestamptz,
  heartbeat_at             timestamptz,
  not_before               timestamptz,
  last_error_code          text,
  result_hash              text,
  approval_id              text,
  approval_hash            text,
  approval_expires_at      timestamptz,
  plan_hash                text,
  capability_hash          text NOT NULL,
  policy_version           text NOT NULL,
  mutation                 boolean NOT NULL,
  idempotent               boolean NOT NULL,
  high_risk                boolean NOT NULL,
  provider_sent            boolean NOT NULL,
  verification_state       text NOT NULL,
  pending_verified         boolean,
  estimated_cost_minor     integer,
  actual_cost_minor        integer,
  environment              text NOT NULL,
  resource_environment     text NOT NULL,
  parent_execution_id      text,
  crash_point              text,
  kind                     text NOT NULL,
  lock_mode                text NOT NULL,
  held_locks               jsonb NOT NULL DEFAULT '[]'::jsonb,
  UNIQUE (organization_id, idempotency_key)
);

CREATE INDEX control_executions_claim_idx
  ON control_executions (organization_id, queued_at)
  WHERE state IN ('QUEUED', 'WAITING', 'RETRY_WAIT');
CREATE INDEX control_executions_lease_idx
  ON control_executions (organization_id, lease_expires_at)
  WHERE lease_expires_at IS NOT NULL;
CREATE INDEX control_executions_plan_idx ON control_executions (organization_id, plan_id);
CREATE INDEX control_executions_state_idx ON control_executions (organization_id, state, queued_at);

CREATE TABLE control_locks (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  resource_type    text NOT NULL,
  resource_id      text NOT NULL,
  lock_owner       text NOT NULL,
  fencing_token    bigint NOT NULL,
  expires_at       timestamptz NOT NULL,
  execution_id     text NOT NULL,
  PRIMARY KEY (organization_id, resource_type, resource_id)
);

CREATE INDEX control_locks_expiry_idx ON control_locks (organization_id, expires_at);

CREATE TABLE control_audit (
  id               text NOT NULL,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  execution_id     text,
  plan_id          text,
  actor_id         text NOT NULL,
  provider         text,
  capability_id    text,
  action           text NOT NULL,
  outcome          text NOT NULL,
  prev_hash        text NOT NULL,
  row_hash         text NOT NULL,
  created_at       timestamptz NOT NULL,
  PRIMARY KEY (organization_id, id)
);

CREATE INDEX control_audit_created_idx ON control_audit (organization_id, created_at);
CREATE INDEX control_audit_execution_idx ON control_audit (organization_id, execution_id);

CREATE TABLE control_usage (
  id                text PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  execution_id      text NOT NULL,
  capability_id     text NOT NULL,
  provider          text NOT NULL,
  units             integer NOT NULL,
  estimated_cost    integer,
  actual_cost       integer,
  created_at        timestamptz NOT NULL
);

CREATE INDEX control_usage_org_idx ON control_usage (organization_id, created_at);

CREATE TABLE control_alerts (
  id               text PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind             text NOT NULL,
  code             text NOT NULL,
  created_at       timestamptz NOT NULL
);

CREATE INDEX control_alerts_org_idx ON control_alerts (organization_id, created_at);

ALTER TABLE control_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE control_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE control_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE control_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE control_alerts ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON control_executions
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
CREATE POLICY tenant_isolation ON control_locks
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
CREATE POLICY tenant_read ON control_audit
  FOR SELECT USING (organization_id = app_current_org());
CREATE POLICY tenant_insert ON control_audit
  FOR INSERT WITH CHECK (organization_id = app_current_org());
CREATE POLICY tenant_purge ON control_audit
  FOR DELETE USING (
    organization_id = app_current_org()
    AND created_at < NULLIF(current_setting('app.retention_before', true), '')::timestamptz
  );
CREATE POLICY tenant_isolation ON control_usage
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
CREATE POLICY tenant_isolation ON control_alerts
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE ON control_executions TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON control_locks TO supermcp_app;
GRANT SELECT, INSERT, DELETE ON control_audit TO supermcp_app;
GRANT SELECT, INSERT, DELETE ON control_usage TO supermcp_app;
GRANT SELECT, INSERT, DELETE ON control_alerts TO supermcp_app;
