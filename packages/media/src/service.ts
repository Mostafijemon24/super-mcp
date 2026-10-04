import type { Principal } from "@super-mcp/authorization";
import { Errors, prefixedId, toAppError } from "@super-mcp/core";
import { assessMediaSpend, type MediaSpendLimits } from "@super-mcp/registry";
import { assertDecodable, inspectImage, promptHash, sha256, transformImage } from "./image.js";
import { assertRequestSupported, findModel, longEdge, priceOf } from "./provider.js";
import { retrieveArtifact, type ArtifactFetch } from "./retrieve.js";
import { storageKey, type MediaStore } from "./store.js";
import {
  MEDIA_POLICY_VERSION,
  TERMINAL_STATES,
  type ArtifactRecord,
  type GenerateRequest,
  type ImageFormat,
  type JobRecord,
  type JobState,
  type MediaApproval,
  type MediaProvider,
  type ProviderJobResult,
} from "./types.js";

const EDGES: Record<JobState, readonly JobState[]> = {
  CREATED: ["VALIDATING", "FAILED"],
  VALIDATING: ["APPROVAL_REQUIRED", "APPROVED", "FAILED"],
  APPROVAL_REQUIRED: ["APPROVED", "FAILED", "CANCELED"],
  APPROVED: ["QUEUED", "FAILED"],
  QUEUED: ["RUNNING", "FAILED", "CANCELED", "EXPIRED"],
  RUNNING: ["VERIFYING", "FAILED", "CANCELED", "EXPIRED", "UNKNOWN"],
  VERIFYING: ["COMPLETED", "VERIFICATION_FAILED", "FAILED"],
  UNKNOWN: ["VERIFYING", "FAILED", "EXPIRED", "CANCELED"],
  COMPLETED: [],
  FAILED: [],
  CANCELED: [],
  EXPIRED: [],
  VERIFICATION_FAILED: [],
};

const FORBIDDEN = ["baseUrl", "endpoint", "apiUrl", "host", "imageUrl", "sourceUrl", "path", "command", "filePath"];

export interface MediaAuditEvent {
  readonly organizationId: string;
  readonly actorId: string;
  readonly jobId?: string;
  readonly capability: string;
  readonly provider?: string;
  readonly model?: string;
  readonly risk: string;
  readonly policy: string;
  readonly approvalId?: string;
  readonly artifactIds: readonly string[];
  readonly verificationState?: string;
  readonly estimatedCostMinor?: number;
  readonly actualCost: number | "UNKNOWN";
  readonly result: "SUCCESS" | "FAILURE";
  readonly failureCode?: string;
  readonly timestamp: string;
}

export interface MediaServiceOptions {
  readonly store: MediaStore;
  readonly providers: readonly MediaProvider[];
  readonly limits?: Partial<MediaSpendLimits>;
  readonly allowedProviders?: readonly string[];
  readonly fetch?: ArtifactFetch;
  readonly allowHosts?: readonly string[];
  readonly resolver?: (hostname: string) => Promise<string[]>;
  readonly maxPolls?: number;
  readonly maxConcurrentTransforms?: number;
  readonly now?: () => Date;
}

const DEFAULT_LIMITS: MediaSpendLimits = {
  maxCostPerOperationMinor: 1_000,
  maxCostPerDayMinor: 5_000,
  maxOutputCount: 4,
  maxLongEdge: 2048,
  approvalCostMinor: 100,
  maxDailyJobs: 50,
  maxConcurrentJobs: 4,
};

/**
 * Typed image generation and transformation.
 * Provider success is not completion: bytes are validated, stored, and checksummed first.
 */
export class MediaService {
  readonly auditEvents: MediaAuditEvent[] = [];
  readonly metrics = { requested: 0, completed: 0, failed: 0, rejected: 0, verificationFailed: 0, storageFailed: 0 };
  private readonly limits: MediaSpendLimits;
  private readonly providers: readonly MediaProvider[];
  private activeTransforms = 0;

  constructor(private readonly options: MediaServiceOptions) {
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.providers = [...options.providers].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  }

  async generate(principal: Principal, input: Record<string, unknown>, approval?: MediaApproval): Promise<Record<string, unknown>> {
    rejectCaller(input);
    this.metrics.requested += 1;
    const connection = await this.connection(principal, input.connectionId);
    const request = normalizeGenerate(input);
    const planned = this.plan(connection.providerId, request);
    const estimate = priceOf(findModel(planned.provider, request.model), request);
    const fingerprint = requestFingerprint(request, planned.provider.id);
    const existing = await this.existingJob(principal.organizationId, fingerprint, input.idempotencyKey);
    if (existing && existing.state !== "APPROVAL_REQUIRED") return this.replay(principal, existing);
    const usage = await this.options.store.dailyUsage(principal.organizationId, this.day());
    const running = await this.options.store.runningCount(principal.organizationId);
    const decision = assessMediaSpend({
      estimatedCostMinor: estimate,
      outputCount: request.outputCount,
      longEdge: longEdge(request.size),
      dailySpendMinor: usage.spendMinor,
      dailyJobs: usage.jobs,
      runningJobs: running,
      limits: this.limits,
    });
    if (decision.decision === "VALIDATION") throw Errors.validation("Image request is outside policy");
    if (decision.decision === "COST_LIMIT") throw Errors.mediaCostLimitExceeded("Image cost is outside policy", { reason: decision.reason });
    if (decision.decision === "QUOTA") throw Errors.mediaQuotaExceeded("Image quota exceeded", { reason: decision.reason });
    const needsApproval = decision.decision === "APPROVAL";
    if (needsApproval) {
      this.bindApproval(approval, {
        organizationId: principal.organizationId,
        provider: planned.provider.id,
        capability: "media.image.generate",
        model: request.model,
        promptHash: promptHash(request.prompt),
        size: request.size,
        outputCount: request.outputCount,
        estimatedCostMinor: estimate,
        risk: "HIGH",
        policyVersion: MEDIA_POLICY_VERSION,
      });
    }
    const job = existing ?? this.newJob(principal, "media.image.generate", planned.provider.id, request, estimate, fingerprint, input.idempotencyKey);
    if (!existing) {
      this.transition(job, "VALIDATING");
      this.transition(job, needsApproval ? "APPROVAL_REQUIRED" : "APPROVED");
      if (!needsApproval) this.transition(job, "QUEUED");
      await this.options.store.insertJob(job);
    }
    if (needsApproval && job.state === "APPROVAL_REQUIRED") {
      this.transition(job, "APPROVED");
      this.transition(job, "QUEUED");
    }
    this.bindApprovalAgain(needsApproval, approval, principal, planned.provider.id, request, estimate);
    if (approval?.approvalId) job.approvalId = approval.approvalId;
    return this.execute(principal, job, planned, request);
  }

  async status(principal: Principal, jobId: string): Promise<Record<string, unknown>> {
    const job = await this.job(principal, jobId);
    if (job.state === "RUNNING" || job.state === "QUEUED" || job.state === "UNKNOWN") await this.reconcile(principal, job);
    const fresh = await this.job(principal, jobId);
    return this.view(principal, fresh);
  }

  async cancel(principal: Principal, jobId: string): Promise<Record<string, unknown>> {
    const job = await this.job(principal, jobId);
    if (TERMINAL_STATES.includes(job.state)) return this.view(principal, job);
    const provider = this.provider(job.providerId);
    if (!provider.supportsCancel) throw Errors.capabilityNotSupported("This media provider cannot cancel a job");
    if (job.providerJobId) await provider.cancel(job.providerJobId);
    if (!TERMINAL_STATES.includes(job.state)) this.transition(job, "CANCELED");
    job.updatedAt = this.now();
    await this.options.store.updateJob(job);
    return this.view(principal, job);
  }

  async inspect(principal: Principal, artifactId: string): Promise<Record<string, unknown>> {
    return this.artifactView(await this.artifact(principal, artifactId));
  }

  async getArtifact(principal: Principal, artifactId: string): Promise<Record<string, unknown>> {
    const artifact = await this.artifact(principal, artifactId);
    const bytes = await this.options.store.getBytes(principal.organizationId, artifact.storageKey);
    if (!bytes) throw Errors.notFound("Media artifact not found");
    return { ...this.artifactView(artifact), byteLength: bytes.length };
  }

  async verify(principal: Principal, artifactId: string): Promise<Record<string, unknown>> {
    const artifact = await this.artifact(principal, artifactId);
    const bytes = await this.options.store.getBytes(principal.organizationId, artifact.storageKey);
    if (!bytes) throw Errors.verificationFailed("Stored image is missing");
    if (sha256(bytes) !== artifact.checksum || bytes.length !== artifact.sizeBytes) {
      throw Errors.verificationFailed("Stored image checksum does not match");
    }
    const info = inspectImage(bytes, artifact.mimeType);
    if (info.width !== artifact.width || info.height !== artifact.height) {
      throw Errors.verificationFailed("Stored image dimensions do not match");
    }
    return { ...this.artifactView(artifact), verified: true, verificationState: "VERIFIED" };
  }

  async transform(principal: Principal, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    rejectCaller(input);
    if (this.activeTransforms >= (this.options.maxConcurrentTransforms ?? 2)) {
      throw Errors.mediaTransformLimitExceeded();
    }
    const source = await this.artifact(principal, input.artifactId);
    const bytes = await this.options.store.getBytes(principal.organizationId, source.storageKey);
    if (!bytes) throw Errors.notFound("Media artifact not found");
    const before = sha256(bytes);
    this.activeTransforms += 1;
    try {
      const kind = input.operation;
      if (kind !== "resize" && kind !== "crop" && kind !== "format" && kind !== "quality") {
        throw Errors.capabilityNotSupported("Image transformation is not supported");
      }
      const produced = await transformImage(bytes, {
        kind,
        ...(typeof input.width === "number" ? { width: input.width } : {}),
        ...(typeof input.height === "number" ? { height: input.height } : {}),
        ...(typeof input.left === "number" ? { left: input.left } : {}),
        ...(typeof input.top === "number" ? { top: input.top } : {}),
        ...(typeof input.format === "string" ? { format: input.format as ImageFormat } : {}),
        ...(typeof input.quality === "number" ? { quality: input.quality } : {}),
      });
      const unchanged = await this.options.store.getBytes(principal.organizationId, source.storageKey);
      if (!unchanged || sha256(unchanged) !== before) throw Errors.internal("Original image changed");
      const job = this.newJob(principal, "media.image.transform", "internal", {
        prompt: "",
        model: "internal",
        size: `${produced.info.width}x${produced.info.height}`,
        quality: "standard",
        format: produced.info.format,
        background: "opaque",
        outputCount: 1,
      }, 0, `transform:${source.id}:${kind}:${produced.info.width}`, undefined);
      this.transition(job, "VALIDATING");
      this.transition(job, "APPROVED");
      this.transition(job, "QUEUED");
      this.transition(job, "RUNNING");
      this.transition(job, "VERIFYING");
      await this.options.store.insertJob(job);
      const artifact = await this.storeArtifact(principal, job, produced.bytes, produced.info.mimeType, source.id);
      this.transition(job, "COMPLETED");
      job.actualCostMinor = 0;
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      await this.audit(principal, job, "LOW", "ALLOW", "SUCCESS", [artifact.id]);
      return {
        jobId: job.id,
        state: job.state,
        provider: "internal",
        capability: job.capability,
        executionMode: "INTERNAL",
        artifacts: [this.artifactView(artifact)],
        estimatedCostMinor: 0,
        actualCost: 0,
      };
    } finally {
      this.activeTransforms -= 1;
    }
  }

  async cleanup(principal: Principal): Promise<{ expired: number }> {
    const expired = await this.options.store.expireAbandoned(principal.organizationId, this.now());
    return { expired };
  }

  async connectionTest(principal: Principal, connectionId: unknown): Promise<Record<string, unknown>> {
    const connection = await this.connection(principal, connectionId);
    const provider = this.provider(connection.providerId);
    try {
      await provider.connectionTest();
    } catch (error) {
      const app = toAppError(error);
      if (app.code !== "INTERNAL") throw app;
      const text = error instanceof Error ? error.message : "";
      if (text.toLowerCase().includes("auth")) throw Errors.mediaProviderAuthRequired();
      throw Errors.mediaProviderUnavailable();
    }
    return { provider: provider.id, state: "AVAILABLE", capability: "media.image.generate" };
  }

  private async execute(principal: Principal, job: JobRecord, planned: Planned, request: GenerateRequest): Promise<Record<string, unknown>> {
    this.transition(job, "RUNNING");
    job.updatedAt = this.now();
    await this.options.store.updateJob(job);
    let provider = planned.provider;
    let result: ProviderJobResult;
    try {
      result = await provider.generate(request);
    } catch (error) {
      const app = toAppError(error);
      if (app.code === "MEDIA_PROVIDER_UNAVAILABLE" && planned.fallback) {
        result = { providerJobId: "primary-unavailable", state: "UNAVAILABLE" };
      } else {
        this.fail(job, "FAILED", app.code === "INTERNAL" ? "MEDIA_PROVIDER_UNAVAILABLE" : app.code);
        await this.options.store.updateJob(job);
        this.metrics.failed += 1;
        throw app.code === "INTERNAL" ? Errors.mediaProviderUnavailable() : app;
      }
    }
    if (result.state === "UNAVAILABLE" && planned.fallback) {
      job.fallbackProviderId = planned.fallback.id;
      job.fallbackReason = "primary provider unavailable";
      provider = planned.fallback;
      job.providerId = provider.id;
      try {
        result = await provider.generate(request);
      } catch (error) {
        const app = toAppError(error);
        this.fail(job, "FAILED", app.code === "INTERNAL" ? "MEDIA_PROVIDER_UNAVAILABLE" : app.code);
        await this.options.store.updateJob(job);
        this.metrics.failed += 1;
        throw app.code === "INTERNAL" ? Errors.mediaProviderUnavailable() : app;
      }
    }
    job.providerJobId = result.providerJobId;
    job.providerId = provider.id;
    return this.applyProviderResult(principal, job, result);
  }

  private async applyProviderResult(principal: Principal, job: JobRecord, result: ProviderJobResult): Promise<Record<string, unknown>> {
    // Provider messages stay data. They are not copied into jobs, audit, or tool results.
    if (result.state === "AUTH_REQUIRED") return this.stop(principal, job, "FAILED", Errors.mediaProviderAuthRequired());
    if (result.state === "REJECTED") {
      this.metrics.rejected += 1;
      return this.stop(principal, job, "FAILED", Errors.mediaProviderRejected());
    }
    if (result.state === "RATE_LIMITED") {
      return this.stop(principal, job, "FAILED", Errors.mediaProviderRateLimited("Media provider rate limit reached", {
        ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
      }));
    }
    if (result.state === "UNAVAILABLE") return this.stop(principal, job, "FAILED", Errors.mediaProviderUnavailable());
    if (result.state === "FAILED") return this.stop(principal, job, "FAILED", Errors.mediaProviderUnavailable("Media provider failed the job"));
    if (result.state === "UNKNOWN") {
      this.transition(job, "UNKNOWN");
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      throw Errors.mediaReconciliationRequired();
    }
    if (result.state === "RUNNING" || result.state === "QUEUED") {
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      await this.audit(principal, job, "MEDIUM", "ALLOW", "SUCCESS", []);
      return this.view(principal, job);
    }
    return this.finish(principal, job, result);
  }

  private async reconcile(principal: Principal, job: JobRecord): Promise<void> {
    if (job.state === "CANCELED" || TERMINAL_STATES.includes(job.state)) return;
    const provider = this.provider(job.providerId);
    job.polls += 1;
    if (!job.providerJobId) return;
    const result = await provider.getJob(job.providerJobId);
    if (result.state === "UNKNOWN") {
      if (job.state !== "UNKNOWN") this.transition(job, "UNKNOWN");
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      return;
    }
    if (result.state === "FAILED") {
      this.transition(job, "FAILED");
      job.failureCode = "MEDIA_PROVIDER_UNAVAILABLE";
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      return;
    }
    if (result.state === "COMPLETED") {
      await this.finish(principal, job, result);
      return;
    }
    if ((result.state === "RUNNING" || result.state === "QUEUED") && job.polls > (this.options.maxPolls ?? 3)) {
      this.transition(job, "EXPIRED");
      job.failureCode = "MEDIA_JOB_TIMEOUT";
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      return;
    }
    job.updatedAt = this.now();
    await this.options.store.updateJob(job);
  }

  private async finish(principal: Principal, job: JobRecord, result: ProviderJobResult): Promise<Record<string, unknown>> {
    if (job.state === "CANCELED") return this.view(principal, job);
    if (job.state === "RUNNING" || job.state === "QUEUED" || job.state === "UNKNOWN") this.transition(job, "VERIFYING");
    const artifacts: ArtifactRecord[] = [];
    try {
      for (const payload of result.artifacts ?? []) {
        const bytes = payload.bytes ?? (payload.url ? await retrieveArtifact(payload.url, this.fetcher(), { allowHosts: this.options.allowHosts, resolver: this.options.resolver }) : undefined);
        if (!bytes) throw Errors.mediaArtifactInvalid("Provider returned no image");
        const info = inspectImage(bytes, payload.mimeType);
        await assertDecodable(bytes, info);
        artifacts.push(await this.storeArtifact(principal, job, bytes, info.mimeType));
      }
      if (artifacts.length === 0) throw Errors.mediaArtifactInvalid("Provider returned no image");
      if (job.state === "VERIFYING") this.transition(job, "COMPLETED");
      job.actualCostMinor = Number.isSafeInteger(result.actualCostMinor) ? result.actualCostMinor! : null;
      if (typeof result.actualCostMinor === "number" && result.actualCostMinor > this.limits.maxCostPerOperationMinor) {
        job.anomaly = "cost_over_policy";
      }
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      this.metrics.completed += 1;
      await this.audit(principal, job, "MEDIUM", "ALLOW", "SUCCESS", artifacts.map((item) => item.id));
      return this.view(principal, job, artifacts);
    } catch (error) {
      const app = toAppError(error);
      const storage = app.code === "MEDIA_STORAGE_FAILED";
      if (storage) this.metrics.storageFailed += 1;
      else this.metrics.verificationFailed += 1;
      if (job.state === "VERIFYING") this.transition(job, "VERIFICATION_FAILED");
      else if (!TERMINAL_STATES.includes(job.state)) this.transition(job, "VERIFICATION_FAILED");
      job.failureCode = app.code;
      job.updatedAt = this.now();
      await this.options.store.updateJob(job);
      await this.audit(principal, job, "MEDIUM", "BLOCK", "FAILURE", [], app.code);
      throw app.code === "INTERNAL" ? Errors.mediaArtifactInvalid() : app;
    }
  }

  private async storeArtifact(principal: Principal, job: JobRecord, bytes: Buffer, mimeType: string, sourceArtifactId?: string): Promise<ArtifactRecord> {
    const info = inspectImage(bytes, mimeType);
    const id = prefixedId("mart");
    const key = storageKey(principal.organizationId, job.id, id);
    await this.options.store.putBytes(key, bytes);
    const artifact: ArtifactRecord = {
      id,
      organizationId: principal.organizationId,
      jobId: job.id,
      ...(sourceArtifactId ? { sourceArtifactId } : {}),
      mediaType: "image",
      mimeType: info.mimeType,
      width: info.width,
      height: info.height,
      sizeBytes: bytes.length,
      checksum: sha256(bytes),
      storageKey: key,
      verificationState: "VERIFIED",
      createdAt: this.now(),
      expiresAt: this.expiry(),
    };
    await this.options.store.insertArtifact(artifact);
    return artifact;
  }

  private plan(connectionProviderId: string, request: GenerateRequest): Planned {
    const supports = (provider: MediaProvider): boolean => {
      if (this.options.allowedProviders && !this.options.allowedProviders.includes(provider.id)) return false;
      try {
        assertRequestSupported(findModel(provider, request.model), request);
        return true;
      } catch {
        return false;
      }
    };
    const primary = this.providers.find((provider) => provider.id === connectionProviderId);
    if (!primary || (this.options.allowedProviders && !this.options.allowedProviders.includes(primary.id))) {
      throw Errors.capabilityNotSupported("No media provider supports this image request");
    }
    assertRequestSupported(findModel(primary, request.model), request);
    const fallback = this.providers.find((provider) => provider.id !== primary.id && supports(provider));
    return { provider: primary, ...(fallback ? { fallback } : {}) };
  }

  private bindApproval(approval: MediaApproval | undefined, expected: Required<Omit<MediaApproval, "approved" | "approvalId">> & { risk: string }): void {
    if (!approval?.approved) throw Errors.approvalRequired("Image generation requires approval");
    const pairs: [keyof MediaApproval, unknown][] = [
      ["organizationId", expected.organizationId],
      ["provider", expected.provider],
      ["capability", expected.capability],
      ["model", expected.model],
      ["promptHash", expected.promptHash],
      ["size", expected.size],
      ["outputCount", expected.outputCount],
      ["estimatedCostMinor", expected.estimatedCostMinor],
      ["risk", expected.risk],
      ["policyVersion", expected.policyVersion],
    ];
    for (const [key, value] of pairs) {
      if (approval[key] !== value) throw Errors.conflict("Approval does not match the media request");
    }
  }

  private bindApprovalAgain(needsApproval: boolean, approval: MediaApproval | undefined, principal: Principal, providerId: string, request: GenerateRequest, estimate: number): void {
    if (!needsApproval) return;
    this.bindApproval(approval, {
      organizationId: principal.organizationId,
      provider: providerId,
      capability: "media.image.generate",
      model: request.model,
      promptHash: promptHash(request.prompt),
      size: request.size,
      outputCount: request.outputCount,
      estimatedCostMinor: estimate,
      risk: "HIGH",
      policyVersion: MEDIA_POLICY_VERSION,
    });
  }

  private async existingJob(organizationId: string, fingerprint: string, key: unknown): Promise<JobRecord | undefined> {
    if (typeof key === "string" && key.length > 0) {
      const byKey = await this.options.store.findIdempotency(organizationId, "media.image.generate", key);
      if (byKey && byKey.fingerprint !== fingerprint) throw Errors.conflict("Idempotency key is already bound to a different image request");
      if (byKey) return byKey;
    }
    return this.options.store.findFingerprint(organizationId, fingerprint);
  }

  private async replay(principal: Principal, job: JobRecord): Promise<Record<string, unknown>> {
    if (job.state === "RUNNING" || job.state === "QUEUED" || job.state === "UNKNOWN") await this.reconcile(principal, job);
    const fresh = await this.job(principal, job.id);
    return this.view(principal, fresh);
  }

  private async stop(principal: Principal, job: JobRecord, state: JobState, error: ReturnType<typeof Errors.mediaProviderUnavailable>): Promise<never> {
    if (!TERMINAL_STATES.includes(job.state)) this.transition(job, state);
    job.failureCode = error.code;
    job.updatedAt = this.now();
    await this.options.store.updateJob(job);
    this.metrics.failed += 1;
    await this.audit(principal, job, "MEDIUM", "BLOCK", "FAILURE", [], error.code);
    throw error;
  }

  private fail(job: JobRecord, state: JobState, code: string): void {
    if (!TERMINAL_STATES.includes(job.state)) this.transition(job, state);
    job.failureCode = code;
    job.updatedAt = this.now();
  }

  private newJob(principal: Principal, capability: string, providerId: string, request: GenerateRequest, estimate: number, fingerprint: string, key: unknown): JobRecord {
    const now = this.now();
    return {
      id: prefixedId("smcp_media_job"),
      organizationId: principal.organizationId,
      actorId: principal.userId,
      capability,
      providerId,
      model: request.model,
      state: "CREATED",
      promptHash: request.prompt ? promptHash(request.prompt) : "internal",
      fingerprint,
      size: request.size,
      quality: request.quality,
      format: request.format,
      background: request.background,
      outputCount: request.outputCount,
      estimatedCostMinor: estimate,
      actualCostMinor: null,
      ...(typeof key === "string" && key ? { idempotencyKey: key } : {}),
      policyVersion: MEDIA_POLICY_VERSION,
      polls: 0,
      createdAt: now,
      updatedAt: now,
      expiresAt: this.expiry(),
    };
  }

  private transition(job: JobRecord, next: JobState): void {
    if (!EDGES[job.state].includes(next)) throw Errors.conflict(`Media job cannot move from ${job.state} to ${next}`);
    job.state = next;
  }

  private async job(principal: Principal, id: unknown): Promise<JobRecord> {
    if (typeof id !== "string") throw Errors.notFound("Media job not found");
    const job = await this.options.store.getJob(principal.organizationId, id);
    if (!job) throw Errors.notFound("Media job not found");
    return job;
  }

  private async artifact(principal: Principal, id: unknown): Promise<ArtifactRecord> {
    if (typeof id !== "string") throw Errors.notFound("Media artifact not found");
    const artifact = await this.options.store.getArtifact(principal.organizationId, id);
    if (!artifact) throw Errors.notFound("Media artifact not found");
    return artifact;
  }

  private async connection(principal: Principal, id: unknown): Promise<{ id: string; providerId: string }> {
    if (typeof id !== "string") throw Errors.requiresInput("A media connectionId is required");
    const connection = await this.options.store.getConnection(principal.organizationId, id);
    if (!connection) throw Errors.notFound("Media provider connection not found");
    return connection;
  }

  private provider(id: string): MediaProvider {
    const provider = this.providers.find((item) => item.id === id);
    if (!provider) throw Errors.mediaProviderUnavailable();
    return provider;
  }

  private fetcher(): ArtifactFetch {
    if (!this.options.fetch) throw Errors.mediaArtifactInvalid("Provider artifact URL is not available");
    return this.options.fetch;
  }

  private async view(principal: Principal, job: JobRecord, artifacts?: readonly ArtifactRecord[]): Promise<Record<string, unknown>> {
    const rows = artifacts ?? await this.options.store.artifactsForJob(principal.organizationId, job.id);
    return {
      jobId: job.id,
      state: job.state,
      provider: job.providerId,
      ...(job.fallbackProviderId ? { fallbackProvider: job.fallbackProviderId, fallbackReason: job.fallbackReason } : {}),
      capability: job.capability,
      model: job.model,
      executionMode: job.providerId === "internal" ? "INTERNAL" : "PROVIDER",
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      artifactCount: rows.length,
      artifacts: rows.map((item) => this.artifactView(item)),
      estimatedCostMinor: job.estimatedCostMinor,
      actualCost: job.actualCostMinor === null ? "UNKNOWN" : job.actualCostMinor,
      ...(job.failureCode ? { failureCode: job.failureCode } : {}),
      ...(job.anomaly ? { anomaly: job.anomaly } : {}),
      ...(job.approvalId ? { approvalId: job.approvalId } : {}),
      policyVersion: job.policyVersion,
    };
  }

  private artifactView(artifact: ArtifactRecord): Record<string, unknown> {
    return {
      artifactId: artifact.id,
      mediaType: artifact.mediaType,
      mimeType: artifact.mimeType,
      width: artifact.width,
      height: artifact.height,
      sizeBytes: artifact.sizeBytes,
      checksum: artifact.checksum,
      jobId: artifact.jobId,
      ...(artifact.sourceArtifactId ? { sourceArtifactId: artifact.sourceArtifactId } : {}),
      createdAt: artifact.createdAt,
      verificationState: artifact.verificationState,
    };
  }

  private async audit(principal: Principal, job: JobRecord, risk: string, policy: string, result: "SUCCESS" | "FAILURE", artifactIds: readonly string[], failureCode?: string): Promise<void> {
    this.auditEvents.push({
      organizationId: principal.organizationId,
      actorId: principal.userId,
      jobId: job.id,
      capability: job.capability,
      provider: job.providerId,
      model: job.model,
      risk,
      policy,
      ...(job.approvalId ? { approvalId: job.approvalId } : {}),
      artifactIds,
      verificationState: job.state,
      estimatedCostMinor: job.estimatedCostMinor,
      actualCost: job.actualCostMinor === null ? "UNKNOWN" : job.actualCostMinor,
      result,
      ...(failureCode ? { failureCode } : {}),
      timestamp: this.now(),
    });
  }

  private now(): string {
    return (this.options.now ?? (() => new Date()))().toISOString();
  }
  private day(): string {
    return this.now().slice(0, 10);
  }
  private expiry(): string {
    return new Date(Date.parse(this.now()) + 7 * 24 * 60 * 60 * 1000).toISOString();
  }
}

interface Planned {
  readonly provider: MediaProvider;
  readonly fallback?: MediaProvider;
}

function rejectCaller(input: Record<string, unknown>): void {
  for (const key of FORBIDDEN) {
    if (input[key] !== undefined) throw Errors.blocked("Arbitrary provider endpoints, URLs, paths, and commands are not accepted");
  }
}

function normalizeGenerate(input: Record<string, unknown>): GenerateRequest {
  const prompt = input.prompt;
  if (typeof prompt !== "string" || prompt.length < 1 || prompt.length > 2_000) throw Errors.validation("Image prompt is invalid");
  if (typeof input.model !== "string" || typeof input.size !== "string") throw Errors.requiresInput("An image model and size are required");
  const outputCount = input.outputCount === undefined ? 1 : input.outputCount;
  if (typeof outputCount !== "number" || !Number.isSafeInteger(outputCount)) throw Errors.validation("Image output count is invalid");
  const format = input.format === undefined ? "png" : input.format;
  const quality = input.quality === undefined ? "standard" : input.quality;
  const background = input.background === undefined ? "opaque" : input.background;
  if (format !== "png" && format !== "jpeg" && format !== "webp") throw Errors.capabilityNotSupported("Image format is not supported");
  if (typeof quality !== "string" || typeof background !== "string") throw Errors.validation("Image options are invalid");
  return { prompt, model: input.model, size: input.size, quality, format, background, outputCount };
}

function requestFingerprint(request: GenerateRequest, providerId: string): string {
  return promptHash(JSON.stringify({
    providerId,
    model: request.model,
    prompt: request.prompt,
    size: request.size,
    quality: request.quality,
    format: request.format,
    background: request.background,
    outputCount: request.outputCount,
  }));
}
