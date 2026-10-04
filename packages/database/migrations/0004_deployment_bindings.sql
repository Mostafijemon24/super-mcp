-- Phase 14 — deployment bindings and deployment history.
-- Security-critical GitHub → ECS relationships are rows, not free JSON.
-- The app role is subject to RLS. Events are append-only.

CREATE TABLE deployment_bindings (
  id                           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id              uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name                         text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  provider                     text NOT NULL CHECK (provider = 'aws_ecs'),
  environment                  text NOT NULL CHECK (environment IN ('staging', 'production')),
  github_connection_id         uuid NOT NULL REFERENCES connections(id) ON DELETE RESTRICT,
  github_repository_id         text NOT NULL,
  github_repository_full_name  text NOT NULL,
  github_installation_id       text NOT NULL,
  aws_connection_id            uuid NOT NULL REFERENCES connections(id) ON DELETE RESTRICT,
  aws_account_id               text NOT NULL CHECK (aws_account_id ~ '^[0-9]{12}$'),
  aws_region                   text NOT NULL,
  ecs_cluster_arn              text NOT NULL CHECK (ecs_cluster_arn LIKE 'arn:%'),
  ecs_service_arn              text NOT NULL CHECK (ecs_service_arn LIKE 'arn:%'),
  ecr_repository_arn           text NOT NULL CHECK (ecr_repository_arn LIKE 'arn:%'),
  task_definition_family       text NOT NULL,
  container_name               text NOT NULL,
  active                       boolean NOT NULL DEFAULT true,
  created_by                   uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);

CREATE INDEX deployment_bindings_org_idx ON deployment_bindings (organization_id, active);

CREATE TABLE deployments (
  id                      uuid PRIMARY KEY,
  organization_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  binding_id              uuid NOT NULL REFERENCES deployment_bindings(id) ON DELETE RESTRICT,
  actor_id                uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status                  text NOT NULL CHECK (status IN (
                            'APPROVED', 'EXECUTING', 'PENDING_VERIFICATION', 'DEPLOYED',
                            'VERIFICATION_FAILED', 'FAILED', 'CONFLICT'
                          )),
  environment             text NOT NULL CHECK (environment IN ('staging', 'production')),
  commit_sha              text NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  workflow_run_id         text,
  current_task_definition text NOT NULL,
  target_task_definition  text NOT NULL,
  target_image_digest     text NOT NULL,
  aws_account_id          text NOT NULL,
  aws_region              text NOT NULL,
  ecs_cluster_arn         text NOT NULL,
  ecs_service_arn         text NOT NULL,
  approval_id             text,
  idempotency_key         text NOT NULL,
  verification            jsonb,
  failure_code            text,
  failure_reason          text,
  started_at              timestamptz,
  completed_at            timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, idempotency_key)
);

CREATE INDEX deployments_org_idx ON deployments (organization_id, created_at);

CREATE TABLE deployment_locks (
  lock_key         text PRIMARY KEY,
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  deployment_id    uuid NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
  acquired_at      timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL
);

CREATE TABLE deployment_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  deployment_id    uuid NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
  binding_id       uuid NOT NULL,
  actor_id         uuid,
  status           text NOT NULL,
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX deployment_events_org_idx ON deployment_events (organization_id, created_at);

ALTER TABLE deployment_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE deployments          ENABLE ROW LEVEL SECURITY;
ALTER TABLE deployment_locks     ENABLE ROW LEVEL SECURITY;
ALTER TABLE deployment_events    ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON deployment_bindings
  USING (organization_id = app_current_org())
  WITH CHECK (
    organization_id = app_current_org()
    AND EXISTS (
      SELECT 1 FROM connections c
      WHERE c.id = github_connection_id AND c.organization_id = app_current_org()
    )
    AND EXISTS (
      SELECT 1 FROM connections c
      WHERE c.id = aws_connection_id AND c.organization_id = app_current_org()
    )
  );

CREATE POLICY tenant_isolation ON deployments
  USING (organization_id = app_current_org())
  WITH CHECK (
    organization_id = app_current_org()
    AND EXISTS (
      SELECT 1 FROM deployment_bindings b
      WHERE b.id = binding_id AND b.organization_id = app_current_org()
    )
  );

CREATE POLICY tenant_isolation ON deployment_locks
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

CREATE POLICY tenant_isolation ON deployment_events
  USING (organization_id = app_current_org())
  WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE ON deployment_bindings TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON deployments TO supermcp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON deployment_locks TO supermcp_app;
GRANT SELECT, INSERT ON deployment_events TO supermcp_app;
