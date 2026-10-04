-- Phase 20 — planner state. Plans do not store credentials or chain-of-thought.

CREATE TABLE agent_plans (
  id                text PRIMARY KEY,
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id          text NOT NULL,
  parent_plan_id    text,
  plan_version      integer NOT NULL,
  intent_hash       text NOT NULL,
  intent_summary    text NOT NULL,
  plan_hash         text NOT NULL,
  state             text NOT NULL,
  risk              text NOT NULL,
  estimated_cost    integer,
  actual_cost       integer,
  policy_version    text NOT NULL,
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL,
  updated_at        timestamptz NOT NULL,
  explanation       text NOT NULL,
  lineage_hashes    text[] NOT NULL DEFAULT '{}',
  replan_count      integer NOT NULL DEFAULT 0,
  tool_calls        integer NOT NULL DEFAULT 0,
  objective_kind    text NOT NULL,
  constraints       jsonb NOT NULL DEFAULT '{}'
);

CREATE INDEX agent_plans_org_idx ON agent_plans (organization_id, created_at DESC);

CREATE TABLE agent_plan_steps (
  id                  text NOT NULL,
  plan_id             text NOT NULL REFERENCES agent_plans(id) ON DELETE CASCADE,
  organization_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  capability_id       text NOT NULL,
  capability_version  text NOT NULL,
  source              text NOT NULL,
  purpose             text NOT NULL,
  input               jsonb NOT NULL,
  dependencies        text[] NOT NULL DEFAULT '{}',
  expected_output     text NOT NULL,
  risk                text NOT NULL,
  verification        text NOT NULL,
  schema_hash         text NOT NULL,
  provider_id         text,
  resource_key        text,
  state               text NOT NULL,
  verification_state  text NOT NULL,
  attempt             integer NOT NULL,
  mutation            boolean NOT NULL,
  idempotent          boolean NOT NULL,
  cost_minor          integer,
  execution_id        text,
  result_hash         text,
  result              jsonb,
  PRIMARY KEY (organization_id, plan_id, id)
);

CREATE INDEX agent_plan_steps_org_idx ON agent_plan_steps (organization_id, plan_id);

CREATE TABLE agent_step_executions (
  id                  text PRIMARY KEY,
  organization_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id             text NOT NULL,
  step_id             text NOT NULL,
  attempt             integer NOT NULL,
  state               text NOT NULL,
  execution_id        text,
  result_hash         text,
  verification_state  text NOT NULL,
  started_at          timestamptz NOT NULL,
  completed_at        timestamptz
);

CREATE INDEX agent_step_executions_org_idx ON agent_step_executions (organization_id, plan_id);

CREATE TABLE agent_plan_locks (
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  resource_key     text NOT NULL,
  plan_id          text NOT NULL,
  PRIMARY KEY (organization_id, resource_key)
);

ALTER TABLE agent_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_plan_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_step_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_plan_locks ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON agent_plans
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
CREATE POLICY tenant_isolation ON agent_plan_steps
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
CREATE POLICY tenant_isolation ON agent_step_executions
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());
CREATE POLICY tenant_isolation ON agent_plan_locks
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE ON agent_plans TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_plan_steps TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_step_executions TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_plan_locks TO supermcp_app;
