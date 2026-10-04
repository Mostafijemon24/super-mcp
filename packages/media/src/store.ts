import { Errors } from "@super-mcp/core";
import type { ArtifactRecord, JobRecord, MediaConnection } from "./types.js";

export interface MediaStore {
  insertJob(job: JobRecord): Promise<void>;
  updateJob(job: JobRecord): Promise<void>;
  getJob(organizationId: string, id: string): Promise<JobRecord | undefined>;
  findIdempotency(organizationId: string, capability: string, key: string): Promise<JobRecord | undefined>;
  findFingerprint(organizationId: string, fingerprint: string): Promise<JobRecord | undefined>;
  runningCount(organizationId: string): Promise<number>;
  dailyUsage(organizationId: string, day: string): Promise<{ spendMinor: number; jobs: number }>;
  insertArtifact(artifact: ArtifactRecord): Promise<void>;
  getArtifact(organizationId: string, id: string): Promise<ArtifactRecord | undefined>;
  artifactsForJob(organizationId: string, jobId: string): Promise<ArtifactRecord[]>;
  putBytes(key: string, bytes: Buffer): Promise<void>;
  getBytes(organizationId: string, key: string): Promise<Buffer | undefined>;
  addConnection(connection: MediaConnection): Promise<void>;
  getConnection(organizationId: string, id: string): Promise<MediaConnection | undefined>;
  expireAbandoned(organizationId: string, now: string): Promise<number>;
}

const RUNNING = new Set(["QUEUED", "RUNNING", "VERIFYING"]);
const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELED", "EXPIRED", "VERIFICATION_FAILED"]);

export function storageKey(organizationId: string, jobId: string, artifactId: string): string {
  for (const part of [organizationId, jobId, artifactId]) {
    if (!part || part.includes("..") || part.includes("/") || part.includes("\\") || part.includes(":")) {
      throw Errors.validation("Storage location is not allowed");
    }
  }
  return `organizations/${organizationId}/media/${jobId}/${artifactId}`;
}

/** Process-local stand-in for the durable store. Tests share one instance across service restarts. */
export class MemoryMediaStore implements MediaStore {
  readonly jobs = new Map<string, JobRecord>();
  readonly artifacts = new Map<string, ArtifactRecord>();
  readonly blobs = new Map<string, { organizationId: string; bytes: Buffer }>();
  readonly connections = new Map<string, MediaConnection>();
  failWrites = false;

  async insertJob(job: JobRecord): Promise<void> {
    this.jobs.set(job.id, { ...job });
  }
  async updateJob(job: JobRecord): Promise<void> {
    const current = this.jobs.get(job.id);
    if (!current || current.organizationId !== job.organizationId) throw Errors.notFound("Media job not found");
    this.jobs.set(job.id, { ...job });
  }
  async getJob(organizationId: string, id: string): Promise<JobRecord | undefined> {
    const job = this.jobs.get(id);
    if (!job || job.organizationId !== organizationId) return undefined;
    return { ...job };
  }
  async findIdempotency(organizationId: string, capability: string, key: string): Promise<JobRecord | undefined> {
    return [...this.jobs.values()].find((job) => job.organizationId === organizationId && job.capability === capability && job.idempotencyKey === key);
  }
  async findFingerprint(organizationId: string, fingerprint: string): Promise<JobRecord | undefined> {
    return [...this.jobs.values()].reverse().find((job) => job.organizationId === organizationId && job.fingerprint === fingerprint && job.state !== "FAILED" && job.state !== "CANCELED" && job.state !== "EXPIRED" && job.state !== "VERIFICATION_FAILED");
  }
  async runningCount(organizationId: string): Promise<number> {
    return [...this.jobs.values()].filter((job) => job.organizationId === organizationId && RUNNING.has(job.state)).length;
  }
  async dailyUsage(organizationId: string, day: string): Promise<{ spendMinor: number; jobs: number }> {
    const rows = [...this.jobs.values()].filter((job) => job.organizationId === organizationId && job.createdAt.slice(0, 10) === day && job.polls >= 0 && job.state !== "APPROVAL_REQUIRED" && job.state !== "CREATED" && job.state !== "VALIDATING");
    return {
      spendMinor: rows.reduce((sum, job) => sum + (job.providerJobId ? job.estimatedCostMinor : 0), 0),
      jobs: rows.filter((job) => job.providerJobId || job.state === "COMPLETED").length,
    };
  }
  async insertArtifact(artifact: ArtifactRecord): Promise<void> {
    this.artifacts.set(artifact.id, { ...artifact });
  }
  async getArtifact(organizationId: string, id: string): Promise<ArtifactRecord | undefined> {
    const artifact = this.artifacts.get(id);
    if (!artifact || artifact.organizationId !== organizationId) return undefined;
    return { ...artifact };
  }
  async artifactsForJob(organizationId: string, jobId: string): Promise<ArtifactRecord[]> {
    return [...this.artifacts.values()].filter((artifact) => artifact.organizationId === organizationId && artifact.jobId === jobId);
  }
  async putBytes(key: string, bytes: Buffer): Promise<void> {
    if (this.failWrites) throw Errors.mediaStorageFailed();
    const organizationId = key.split("/")[1];
    if (!organizationId) throw Errors.validation("Storage location is not allowed");
    this.blobs.set(key, { organizationId, bytes: Buffer.from(bytes) });
  }
  async getBytes(organizationId: string, key: string): Promise<Buffer | undefined> {
    const blob = this.blobs.get(key);
    if (!blob || blob.organizationId !== organizationId) return undefined;
    return Buffer.from(blob.bytes);
  }
  async addConnection(connection: MediaConnection): Promise<void> {
    this.connections.set(connection.id, connection);
  }
  async getConnection(organizationId: string, id: string): Promise<MediaConnection | undefined> {
    const connection = this.connections.get(id);
    if (!connection || connection.organizationId !== organizationId) return undefined;
    return connection;
  }
  async expireAbandoned(organizationId: string, now: string): Promise<number> {
    let expired = 0;
    for (const job of this.jobs.values()) {
      if (job.organizationId !== organizationId || TERMINAL.has(job.state) || job.expiresAt > now) continue;
      job.state = "EXPIRED";
      job.failureCode = "MEDIA_JOB_TIMEOUT";
      job.updatedAt = now;
      expired += 1;
    }
    return expired;
  }
}
