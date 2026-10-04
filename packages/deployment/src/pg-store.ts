import { Errors } from "@super-mcp/core";
import type { Database } from "@super-mcp/database";
import { assertTransition } from "./state.js";
import type { DeploymentPatch, DeploymentStore, NewBinding, NewDeployment, StoreScope } from "./store.js";
import {
  DEPLOYMENT_PROVIDER,
  type DeploymentBinding,
  type DeploymentOperation,
  type DeploymentProvenance,
  type DeploymentRecord,
  type DeploymentStatus,
  type DeploymentVerification,
  type HealthEvidence,
  type HealthStatus,
} from "./types.js";

interface BindingRow {
  id: string;
  organization_id: string;
  name: string;
  provider: "aws_ecs";
  environment: DeploymentBinding["environment"];
  github_connection_id: string;
  github_repository_id: string;
  github_repository_full_name: string;
  github_installation_id: string;
  aws_connection_id: string;
  aws_account_id: string;
  aws_region: string;
  ecs_cluster_arn: string;
  ecs_service_arn: string;
  ecr_repository_arn: string;
  task_definition_family: string;
  container_name: string;
  active: boolean;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DeploymentRow {
  id: string;
  organization_id: string;
  binding_id: string;
  actor_id: string;
  status: DeploymentStatus;
  operation: DeploymentOperation;
  provenance: DeploymentProvenance;
  source_deployment_id: string | null;
  environment: DeploymentRecord["environment"];
  commit_sha: string;
  workflow_run_id: string | null;
  current_task_definition: string;
  target_task_definition: string;
  target_image_digest: string;
  aws_account_id: string;
  aws_region: string;
  ecs_cluster_arn: string;
  ecs_service_arn: string;
  approval_id: string | null;
  idempotency_key: string;
  verification: DeploymentVerification | null;
  health_status: HealthStatus;
  health_evidence: HealthEvidence | null;
  health_observed_at: Date | string | null;
  verified_good_at: Date | string | null;
  invalidated_at: Date | string | null;
  invalidation_reason: string | null;
  ecs_rollout_state: string | null;
  ecs_deployment_status: string | null;
  failure_code: string | null;
  failure_reason: string | null;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
}

export class PgDeploymentStore implements DeploymentStore {
  constructor(private readonly db: Database) {}

  createBinding(scope: StoreScope, input: NewBinding, now: string): Promise<DeploymentBinding> {
    return this.db.withTenant(scope, async (q) => {
      try {
        const rows = await q.query<BindingRow>(
          `INSERT INTO deployment_bindings (
             organization_id, name, provider, environment,
             github_connection_id, github_repository_id, github_repository_full_name, github_installation_id,
             aws_connection_id, aws_account_id, aws_region,
             ecs_cluster_arn, ecs_service_arn, ecr_repository_arn,
             task_definition_family, container_name, created_by, created_at, updated_at
           ) VALUES (
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18
           ) RETURNING *`,
          [
            scope.organizationId,
            input.name,
            DEPLOYMENT_PROVIDER,
            input.environment,
            input.githubConnectionId,
            input.githubRepositoryId,
            input.githubRepositoryFullName,
            input.githubInstallationId,
            input.awsConnectionId,
            input.awsAccountId,
            input.awsRegion,
            input.ecsClusterArn,
            input.ecsServiceArn,
            input.ecrRepositoryArn,
            input.taskDefinitionFamily,
            input.containerName,
            input.createdBy,
            now,
          ],
        );
        return mapBinding(rows[0]!);
      } catch (error) {
        if (isUnique(error)) throw Errors.conflict("A deployment binding with that name already exists");
        throw error;
      }
    });
  }

  getBinding(scope: StoreScope, id: string): Promise<DeploymentBinding | undefined> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<BindingRow>("SELECT * FROM deployment_bindings WHERE id = $1", [id]);
      return rows[0] ? mapBinding(rows[0]) : undefined;
    });
  }

  listBindings(scope: StoreScope): Promise<DeploymentBinding[]> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<BindingRow>("SELECT * FROM deployment_bindings ORDER BY created_at");
      return rows.map(mapBinding);
    });
  }

  renameBinding(scope: StoreScope, id: string, name: string, now: string): Promise<DeploymentBinding | undefined> {
    return this.db.withTenant(scope, async (q) => {
      try {
        const rows = await q.query<BindingRow>(
          "UPDATE deployment_bindings SET name = $2, updated_at = $3 WHERE id = $1 RETURNING *",
          [id, name, now],
        );
        return rows[0] ? mapBinding(rows[0]) : undefined;
      } catch (error) {
        if (isUnique(error)) throw Errors.conflict("A deployment binding with that name already exists");
        throw error;
      }
    });
  }

  disableBinding(scope: StoreScope, id: string, now: string): Promise<DeploymentBinding | undefined> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<BindingRow>(
        "UPDATE deployment_bindings SET active = false, updated_at = $2 WHERE id = $1 RETURNING *",
        [id, now],
      );
      return rows[0] ? mapBinding(rows[0]) : undefined;
    });
  }

  findByIdempotency(scope: StoreScope, key: string): Promise<DeploymentRecord | undefined> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>("SELECT * FROM deployments WHERE idempotency_key = $1", [key]);
      return rows[0] ? mapDeployment(rows[0]) : undefined;
    });
  }

  getDeployment(scope: StoreScope, id: string): Promise<DeploymentRecord | undefined> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>("SELECT * FROM deployments WHERE id = $1", [id]);
      return rows[0] ? mapDeployment(rows[0]) : undefined;
    });
  }

  insertDeployment(scope: StoreScope, input: NewDeployment, now: string): Promise<{ row: DeploymentRecord; created: boolean }> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>(
        `INSERT INTO deployments (
           id, organization_id, binding_id, actor_id, status, operation, provenance, source_deployment_id,
           environment, commit_sha, workflow_run_id,
           current_task_definition, target_task_definition, target_image_digest,
           aws_account_id, aws_region, ecs_cluster_arn, ecs_service_arn, approval_id, idempotency_key, created_at
         ) VALUES (
           $1,$2,$3,$4,'APPROVED',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
         ) ON CONFLICT (organization_id, idempotency_key) DO NOTHING RETURNING *`,
        [
          input.id,
          scope.organizationId,
          input.bindingId,
          input.actorId,
          input.operation ?? "DEPLOY",
          input.provenance ?? "SUPER_MCP",
          input.sourceDeploymentId ?? null,
          input.environment,
          input.commitSha,
          input.workflowRunId ?? null,
          input.currentTaskDefinition,
          input.targetTaskDefinition,
          input.targetImageDigest,
          input.awsAccountId,
          input.awsRegion,
          input.ecsClusterArn,
          input.ecsServiceArn,
          input.approvalId ?? null,
          input.idempotencyKey,
          now,
        ],
      );
      if (rows[0]) return { row: mapDeployment(rows[0]), created: true };
      const existing = await q.query<DeploymentRow>("SELECT * FROM deployments WHERE idempotency_key = $1", [
        input.idempotencyKey,
      ]);
      if (!existing[0]) throw Errors.conflict("Deployment idempotency key collided");
      return { row: mapDeployment(existing[0]), created: false };
    });
  }

  listVerifiedGood(scope: StoreScope, bindingId: string): Promise<DeploymentRecord[]> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>(
        `SELECT * FROM deployments
         WHERE binding_id = $1 AND verified_good_at IS NOT NULL AND invalidated_at IS NULL
         ORDER BY verified_good_at DESC`,
        [bindingId],
      );
      return rows.map(mapDeployment);
    });
  }

  findRecovery(scope: StoreScope, sourceDeploymentId: string): Promise<DeploymentRecord | undefined> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>(
        `SELECT * FROM deployments
         WHERE source_deployment_id = $1 AND provenance = 'SUPER_MCP'
         ORDER BY created_at DESC
         LIMIT 1`,
        [sourceDeploymentId],
      );
      return rows[0] ? mapDeployment(rows[0]) : undefined;
    });
  }

  recordHealth(scope: StoreScope, id: string, patch: DeploymentPatch): Promise<DeploymentRecord | undefined> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>(
        `UPDATE deployments SET
           health_status = COALESCE($2, health_status),
           health_evidence = COALESCE($3::jsonb, health_evidence),
           health_observed_at = COALESCE($4, health_observed_at),
           verified_good_at = COALESCE($5, verified_good_at),
           invalidated_at = COALESCE($6, invalidated_at),
           invalidation_reason = COALESCE($7, invalidation_reason),
           ecs_rollout_state = COALESCE($8, ecs_rollout_state),
           ecs_deployment_status = COALESCE($9, ecs_deployment_status)
         WHERE id = $1
         RETURNING *`,
        [
          id,
          patch.healthStatus ?? null,
          patch.healthEvidence ? JSON.stringify(patch.healthEvidence) : null,
          patch.healthObservedAt ?? null,
          patch.verifiedGoodAt ?? null,
          patch.invalidatedAt ?? null,
          patch.invalidationReason ?? null,
          patch.ecsRolloutState ?? null,
          patch.ecsDeploymentStatus ?? null,
        ],
      );
      return rows[0] ? mapDeployment(rows[0]) : undefined;
    });
  }

  invalidate(scope: StoreScope, id: string, reason: string, now: string): Promise<DeploymentRecord | undefined> {
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>(
        `UPDATE deployments SET invalidated_at = $2, invalidation_reason = $3
         WHERE id = $1 AND verified_good_at IS NOT NULL AND invalidated_at IS NULL
         RETURNING *`,
        [id, now, reason],
      );
      return rows[0] ? mapDeployment(rows[0]) : undefined;
    });
  }

  transition(
    scope: StoreScope,
    id: string,
    from: DeploymentStatus,
    to: DeploymentStatus,
    patch: DeploymentPatch,
    now: string,
  ): Promise<DeploymentRecord | undefined> {
    assertTransition(from, to);
    const terminal =
      to === "DEPLOYED" ||
      to === "VERIFICATION_FAILED" ||
      to === "FAILED" ||
      to === "CONFLICT" ||
      to === "ROLLED_BACK" ||
      to === "ROLLBACK_FAILED" ||
      to === "RECOVERY_FAILED" ||
      to === "AWS_MANAGED_ROLLED_BACK";
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<DeploymentRow>(
        `UPDATE deployments SET
           status = $3,
           verification = COALESCE($4::jsonb, verification),
           failure_code = COALESCE($5, failure_code),
           failure_reason = COALESCE($6, failure_reason),
           started_at = COALESCE($7, started_at),
           completed_at = CASE WHEN $8::boolean THEN COALESCE($9, completed_at, $10::timestamptz) ELSE completed_at END,
           health_status = COALESCE($11, health_status),
           health_evidence = COALESCE($12::jsonb, health_evidence),
           health_observed_at = COALESCE($13, health_observed_at),
           verified_good_at = COALESCE($14, verified_good_at),
           ecs_rollout_state = COALESCE($15, ecs_rollout_state),
           ecs_deployment_status = COALESCE($16, ecs_deployment_status)
         WHERE id = $1 AND status = $2
         RETURNING *`,
        [
          id,
          from,
          to,
          patch.verification ? JSON.stringify(patch.verification) : null,
          patch.failureCode ?? null,
          patch.failureReason ?? null,
          patch.startedAt ?? null,
          terminal,
          patch.completedAt ?? null,
          now,
          patch.healthStatus ?? null,
          patch.healthEvidence ? JSON.stringify(patch.healthEvidence) : null,
          patch.healthObservedAt ?? null,
          patch.verifiedGoodAt ?? null,
          patch.ecsRolloutState ?? null,
          patch.ecsDeploymentStatus ?? null,
        ],
      );
      return rows[0] ? mapDeployment(rows[0]) : undefined;
    });
  }

  acquireLock(scope: StoreScope, key: string, deploymentId: string, nowMs: number, ttlMs: number): Promise<boolean> {
    const expires = new Date(nowMs + ttlMs).toISOString();
    return this.db.withTenant(scope, async (q) => {
      const rows = await q.query<{ lock_key: string }>(
        `INSERT INTO deployment_locks (lock_key, organization_id, deployment_id, expires_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (lock_key) DO UPDATE
           SET deployment_id = EXCLUDED.deployment_id,
               acquired_at = now(),
               expires_at = EXCLUDED.expires_at
           WHERE deployment_locks.expires_at < now()
         RETURNING lock_key`,
        [key, scope.organizationId, deploymentId, expires],
      );
      return rows.length > 0;
    });
  }

  releaseLock(scope: StoreScope, key: string, deploymentId: string): Promise<void> {
    return this.db.withTenant(scope, async (q) => {
      await q.query("DELETE FROM deployment_locks WHERE lock_key = $1 AND deployment_id = $2", [key, deploymentId]);
    });
  }

  appendEvent(
    scope: StoreScope,
    deploymentId: string,
    bindingId: string,
    status: string,
    now: string,
    detail?: Record<string, unknown>,
  ): Promise<void> {
    return this.db.withTenant(scope, async (q) => {
      await q.query(
        `INSERT INTO deployment_events (organization_id, deployment_id, binding_id, actor_id, status, detail, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [scope.organizationId, deploymentId, bindingId, scope.userId, status, JSON.stringify(detail ?? {}), now],
      );
    });
  }
}

function iso(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapBinding(row: BindingRow): DeploymentBinding {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    provider: DEPLOYMENT_PROVIDER,
    environment: row.environment,
    githubConnectionId: row.github_connection_id,
    githubRepositoryId: row.github_repository_id,
    githubRepositoryFullName: row.github_repository_full_name,
    githubInstallationId: row.github_installation_id,
    awsConnectionId: row.aws_connection_id,
    awsAccountId: row.aws_account_id,
    awsRegion: row.aws_region,
    ecsClusterArn: row.ecs_cluster_arn,
    ecsServiceArn: row.ecs_service_arn,
    ecrRepositoryArn: row.ecr_repository_arn,
    taskDefinitionFamily: row.task_definition_family,
    containerName: row.container_name,
    active: row.active,
    createdBy: row.created_by,
    createdAt: iso(row.created_at) ?? "",
    updatedAt: iso(row.updated_at) ?? "",
  };
}

function mapDeployment(row: DeploymentRow): DeploymentRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    bindingId: row.binding_id,
    actorId: row.actor_id,
    status: row.status,
    operation: row.operation,
    provenance: row.provenance,
    ...(row.source_deployment_id ? { sourceDeploymentId: row.source_deployment_id } : {}),
    environment: row.environment,
    commitSha: row.commit_sha,
    ...(row.workflow_run_id ? { workflowRunId: row.workflow_run_id } : {}),
    currentTaskDefinition: row.current_task_definition,
    targetTaskDefinition: row.target_task_definition,
    targetImageDigest: row.target_image_digest,
    awsAccountId: row.aws_account_id,
    awsRegion: row.aws_region,
    ecsClusterArn: row.ecs_cluster_arn,
    ecsServiceArn: row.ecs_service_arn,
    ...(row.approval_id ? { approvalId: row.approval_id } : {}),
    idempotencyKey: row.idempotency_key,
    ...(row.verification ? { verification: row.verification } : {}),
    healthStatus: row.health_status,
    ...(row.health_evidence ? { healthEvidence: row.health_evidence } : {}),
    ...(iso(row.health_observed_at) ? { healthObservedAt: iso(row.health_observed_at) } : {}),
    ...(iso(row.verified_good_at) ? { verifiedGoodAt: iso(row.verified_good_at) } : {}),
    ...(iso(row.invalidated_at) ? { invalidatedAt: iso(row.invalidated_at) } : {}),
    ...(row.invalidation_reason ? { invalidationReason: row.invalidation_reason } : {}),
    ...(row.ecs_rollout_state ? { ecsRolloutState: row.ecs_rollout_state } : {}),
    ...(row.ecs_deployment_status ? { ecsDeploymentStatus: row.ecs_deployment_status } : {}),
    ...(row.failure_code ? { failureCode: row.failure_code } : {}),
    ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
    ...(iso(row.started_at) ? { startedAt: iso(row.started_at) } : {}),
    ...(iso(row.completed_at) ? { completedAt: iso(row.completed_at) } : {}),
    createdAt: iso(row.created_at) ?? "",
  };
}

function isUnique(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "23505";
}
