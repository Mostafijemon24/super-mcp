-- Phase 15 — health, verified-good history, and recovery rows.
-- Extends the Phase 14 deployment tables. Events stay append-only.

ALTER TABLE deployments DROP CONSTRAINT IF EXISTS deployments_status_check;

ALTER TABLE deployments ADD CONSTRAINT deployments_status_check CHECK (status IN (
  'APPROVED', 'EXECUTING', 'PENDING_VERIFICATION', 'DEPLOYED',
  'VERIFICATION_FAILED', 'FAILED', 'CONFLICT',
  'ROLLING_BACK', 'ROLLBACK_PENDING_VERIFICATION', 'ROLLED_BACK',
  'ROLLBACK_FAILED', 'RECOVERY_FAILED',
  'AWS_MANAGED_RECOVERY', 'AWS_MANAGED_ROLLED_BACK'
));

ALTER TABLE deployments
  ADD COLUMN operation text NOT NULL DEFAULT 'DEPLOY' CHECK (operation IN ('DEPLOY', 'ROLLBACK')),
  ADD COLUMN provenance text NOT NULL DEFAULT 'SUPER_MCP' CHECK (provenance IN ('SUPER_MCP', 'AWS_MANAGED')),
  ADD COLUMN source_deployment_id uuid REFERENCES deployments(id) ON DELETE RESTRICT,
  ADD COLUMN health_status text NOT NULL DEFAULT 'UNKNOWN' CHECK (health_status IN (
    'UNKNOWN', 'HEALTHY', 'DEGRADED', 'FAILED', 'RECOVERING', 'RECOVERED'
  )),
  ADD COLUMN verified_good_at timestamptz,
  ADD COLUMN invalidated_at timestamptz,
  ADD COLUMN invalidation_reason text,
  ADD COLUMN ecs_rollout_state text,
  ADD COLUMN ecs_deployment_status text,
  ADD COLUMN health_evidence jsonb,
  ADD COLUMN health_observed_at timestamptz;

CREATE INDEX deployments_verified_good_idx
  ON deployments (organization_id, binding_id, ecs_service_arn, verified_good_at DESC)
  WHERE verified_good_at IS NOT NULL AND invalidated_at IS NULL;
