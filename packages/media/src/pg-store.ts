import type { Database, Querier } from "@super-mcp/database";
import { Errors } from "@super-mcp/core";
import type { ArtifactRecord, JobRecord, JobState, MediaConnection } from "./types.js";
import type { MediaStore } from "./store.js";

interface JobRow {
  id: string;
  organization_id: string;
  actor_id: string;
  capability: string;
  provider_id: string;
  fallback_provider_id: string | null;
  fallback_reason: string | null;
  provider_job_id: string | null;
  model: string;
  state: JobState;
  prompt_hash: string;
  fingerprint: string;
  size: string;
  quality: string;
  format: string;
  background: string;
  output_count: number;
  estimated_cost_minor: string | number;
  actual_cost_minor: string | number | null;
  approval_id: string | null;
  idempotency_key: string | null;
  policy_version: string;
  failure_code: string | null;
  anomaly: string | null;
  polls: number;
  created_at: Date | string;
  updated_at: Date | string;
  expires_at: Date | string;
}

interface ArtifactRow {
  id: string;
  organization_id: string;
  job_id: string;
  source_artifact_id: string | null;
  media_type: "image";
  mime_type: string;
  width: number;
  height: number;
  size_bytes: string | number;
  checksum: string;
  storage_key: string;
  verification_state: "VERIFIED" | "FAILED";
  created_at: Date | string;
  expires_at: Date | string;
}

/**
 * Durable media store. Every query runs inside the job's organization context.
 * A connection with no tenant GUC sees no rows.
 */
export class PgMediaStore implements MediaStore {
  constructor(private readonly db: Database) {}

  async insertJob(job: JobRecord): Promise<void> {
    await this.tx(job.organizationId, (q) => q.query(
      `INSERT INTO media_jobs (
        id, organization_id, actor_id, capability, provider_id, fallback_provider_id, fallback_reason,
        provider_job_id, model, state, prompt_hash, fingerprint, size, quality, format, background,
        output_count, estimated_cost_minor, actual_cost_minor, approval_id, idempotency_key,
        policy_version, failure_code, anomaly, polls, created_at, updated_at, expires_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28
      )`,
      jobParams(job),
    ));
  }

  async updateJob(job: JobRecord): Promise<void> {
    const rows = await this.tx(job.organizationId, (q) => q.query<{ id: string }>(
      `UPDATE media_jobs SET
        provider_id = $3, fallback_provider_id = $4, fallback_reason = $5, provider_job_id = $6,
        state = $7, actual_cost_minor = $8, approval_id = $9, failure_code = $10, anomaly = $11,
        polls = $12, updated_at = $13
       WHERE id = $1 AND organization_id = $2
       RETURNING id`,
      [
        job.id, job.organizationId, job.providerId, job.fallbackProviderId ?? null, job.fallbackReason ?? null,
        job.providerJobId ?? null, job.state, job.actualCostMinor, job.approvalId ?? null,
        job.failureCode ?? null, job.anomaly ?? null, job.polls, job.updatedAt,
      ],
    ));
    if (rows.length === 0) throw Errors.notFound("Media job not found");
  }

  async getJob(organizationId: string, id: string): Promise<JobRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<JobRow>(
      "SELECT * FROM media_jobs WHERE id = $1 AND organization_id = $2",
      [id, organizationId],
    ));
    return rows[0] ? toJob(rows[0]) : undefined;
  }

  async findIdempotency(organizationId: string, capability: string, key: string): Promise<JobRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<JobRow>(
      "SELECT * FROM media_jobs WHERE organization_id = $1 AND capability = $2 AND idempotency_key = $3",
      [organizationId, capability, key],
    ));
    return rows[0] ? toJob(rows[0]) : undefined;
  }

  async findFingerprint(organizationId: string, fingerprint: string): Promise<JobRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<JobRow>(
      `SELECT * FROM media_jobs
       WHERE organization_id = $1 AND fingerprint = $2
         AND state NOT IN ('FAILED', 'CANCELED', 'EXPIRED', 'VERIFICATION_FAILED')
       ORDER BY created_at DESC LIMIT 1`,
      [organizationId, fingerprint],
    ));
    return rows[0] ? toJob(rows[0]) : undefined;
  }

  async runningCount(organizationId: string): Promise<number> {
    const rows = await this.tx(organizationId, (q) => q.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM media_jobs
       WHERE organization_id = $1 AND state IN ('QUEUED', 'RUNNING', 'VERIFYING')`,
      [organizationId],
    ));
    return Number(rows[0]?.count ?? 0);
  }

  async dailyUsage(organizationId: string, day: string): Promise<{ spendMinor: number; jobs: number }> {
    const rows = await this.tx(organizationId, (q) => q.query<{ spend: string; jobs: string }>(
      `SELECT
         COALESCE(sum(estimated_cost_minor) FILTER (WHERE provider_job_id IS NOT NULL), 0)::text AS spend,
         count(*) FILTER (WHERE provider_job_id IS NOT NULL OR state = 'COMPLETED')::text AS jobs
       FROM media_jobs
       WHERE organization_id = $1
         AND created_at::date = $2::date
         AND state NOT IN ('APPROVAL_REQUIRED', 'CREATED', 'VALIDATING')`,
      [organizationId, day],
    ));
    return { spendMinor: Number(rows[0]?.spend ?? 0), jobs: Number(rows[0]?.jobs ?? 0) };
  }

  async insertArtifact(artifact: ArtifactRecord): Promise<void> {
    await this.tx(artifact.organizationId, (q) => q.query(
      `INSERT INTO media_artifacts (
        id, organization_id, job_id, source_artifact_id, media_type, mime_type, width, height,
        size_bytes, checksum, storage_key, verification_state, created_at, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        artifact.id, artifact.organizationId, artifact.jobId, artifact.sourceArtifactId ?? null,
        artifact.mediaType, artifact.mimeType, artifact.width, artifact.height, artifact.sizeBytes,
        artifact.checksum, artifact.storageKey, artifact.verificationState, artifact.createdAt, artifact.expiresAt,
      ],
    ));
  }

  async getArtifact(organizationId: string, id: string): Promise<ArtifactRecord | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<ArtifactRow>(
      "SELECT * FROM media_artifacts WHERE id = $1 AND organization_id = $2",
      [id, organizationId],
    ));
    return rows[0] ? toArtifact(rows[0]) : undefined;
  }

  async artifactsForJob(organizationId: string, jobId: string): Promise<ArtifactRecord[]> {
    const rows = await this.tx(organizationId, (q) => q.query<ArtifactRow>(
      "SELECT * FROM media_artifacts WHERE organization_id = $1 AND job_id = $2 ORDER BY created_at",
      [organizationId, jobId],
    ));
    return rows.map(toArtifact);
  }

  async putBytes(key: string, bytes: Buffer): Promise<void> {
    const organizationId = key.split("/")[1];
    if (!organizationId) throw Errors.validation("Storage location is not allowed");
    await this.tx(organizationId, (q) => q.query(
      "INSERT INTO media_objects (storage_key, organization_id, body) VALUES ($1, $2, $3)",
      [key, organizationId, bytes],
    ));
  }

  async getBytes(organizationId: string, key: string): Promise<Buffer | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<{ body: Buffer }>(
      "SELECT body FROM media_objects WHERE storage_key = $1 AND organization_id = $2",
      [key, organizationId],
    ));
    const body = rows[0]?.body;
    return body ? Buffer.from(body) : undefined;
  }

  async addConnection(connection: MediaConnection): Promise<void> {
    await this.tx(connection.organizationId, (q) => q.query(
      "INSERT INTO media_connections (id, organization_id, provider_id) VALUES ($1, $2, $3)",
      [connection.id, connection.organizationId, connection.providerId],
    ));
  }

  async getConnection(organizationId: string, id: string): Promise<MediaConnection | undefined> {
    const rows = await this.tx(organizationId, (q) => q.query<MediaConnection & { organization_id: string; provider_id: string }>(
      "SELECT id, organization_id, provider_id FROM media_connections WHERE id = $1 AND organization_id = $2",
      [id, organizationId],
    ));
    const row = rows[0];
    if (!row) return undefined;
    return { id: row.id, organizationId: row.organization_id, providerId: row.provider_id };
  }

  async expireAbandoned(organizationId: string, now: string): Promise<number> {
    const rows = await this.tx(organizationId, (q) => q.query<{ id: string }>(
      `UPDATE media_jobs
       SET state = 'EXPIRED', failure_code = 'MEDIA_JOB_TIMEOUT', updated_at = $2
       WHERE organization_id = $1
         AND expires_at <= $2
         AND state NOT IN ('COMPLETED', 'FAILED', 'CANCELED', 'EXPIRED', 'VERIFICATION_FAILED')
       RETURNING id`,
      [organizationId, now],
    ));
    return rows.length;
  }

  private tx<T>(organizationId: string, fn: (db: Querier) => Promise<T>): Promise<T> {
    return this.db.withTenant({ organizationId, userId: organizationId }, fn);
  }
}

function jobParams(job: JobRecord): unknown[] {
  return [
    job.id, job.organizationId, job.actorId, job.capability, job.providerId,
    job.fallbackProviderId ?? null, job.fallbackReason ?? null, job.providerJobId ?? null,
    job.model, job.state, job.promptHash, job.fingerprint, job.size, job.quality, job.format,
    job.background, job.outputCount, job.estimatedCostMinor, job.actualCostMinor,
    job.approvalId ?? null, job.idempotencyKey ?? null, job.policyVersion,
    job.failureCode ?? null, job.anomaly ?? null, job.polls, job.createdAt, job.updatedAt, job.expiresAt,
  ];
}

function toJob(row: JobRow): JobRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    actorId: row.actor_id,
    capability: row.capability,
    providerId: row.provider_id,
    ...(row.fallback_provider_id ? { fallbackProviderId: row.fallback_provider_id, fallbackReason: row.fallback_reason ?? undefined } : {}),
    ...(row.provider_job_id ? { providerJobId: row.provider_job_id } : {}),
    model: row.model,
    state: row.state,
    promptHash: row.prompt_hash,
    fingerprint: row.fingerprint,
    size: row.size,
    quality: row.quality,
    format: row.format,
    background: row.background,
    outputCount: row.output_count,
    estimatedCostMinor: Number(row.estimated_cost_minor),
    actualCostMinor: row.actual_cost_minor === null ? null : Number(row.actual_cost_minor),
    ...(row.approval_id ? { approvalId: row.approval_id } : {}),
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
    policyVersion: row.policy_version,
    ...(row.failure_code ? { failureCode: row.failure_code } : {}),
    ...(row.anomaly ? { anomaly: row.anomaly } : {}),
    polls: row.polls,
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
    expiresAt: stamp(row.expires_at),
  };
}

function toArtifact(row: ArtifactRow): ArtifactRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    jobId: row.job_id,
    ...(row.source_artifact_id ? { sourceArtifactId: row.source_artifact_id } : {}),
    mediaType: "image",
    mimeType: row.mime_type,
    width: row.width,
    height: row.height,
    sizeBytes: Number(row.size_bytes),
    checksum: row.checksum,
    storageKey: row.storage_key,
    verificationState: row.verification_state,
    createdAt: stamp(row.created_at),
    expiresAt: stamp(row.expires_at),
  };
}

function stamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
