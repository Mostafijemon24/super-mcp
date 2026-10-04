import { describe, expect, it } from "vitest";
import { AppError, ProviderStatus } from "@super-mcp/core";
import type { Principal, Role } from "@super-mcp/authorization";
import { ProviderRegistry, ToolExecutor, ToolRegistry, type ExecutionContext } from "@super-mcp/registry";
import { FakeMediaProvider } from "./fake-provider.js";
import { inspectImage, promptHash, solidPng } from "./image.js";
import { buildOpenAiImageBody, OpenAiImageProvider } from "./openai.js";
import { storageKey, MemoryMediaStore } from "./store.js";
import { MediaService } from "./service.js";
import { createMediaTools, mediaProvider } from "./tools.js";
import { MEDIA_POLICY_VERSION, type MediaApproval } from "./types.js";

const ORG = "org-a";
const ORG_B = "org-b";

function principal(org = ORG, role: Role = "MANAGER"): Principal {
  return { userId: org === ORG ? "user-a" : "user-b", organizationId: org, role };
}

async function failure(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected a typed failure");
}

function harness(options?: { cancel?: boolean; limits?: ConstructorParameters<typeof MediaService>[0]["limits"]; maxPolls?: number }) {
  const provider = new FakeMediaProvider("fixture", 1, options?.cancel ?? true);
  const fallback = new FakeMediaProvider("fixture-b", 2, true);
  const store = new MemoryMediaStore();
  const service = new MediaService({
    store,
    providers: [provider, fallback],
    ...(options?.limits ? { limits: options.limits } : {}),
    ...(options?.maxPolls ? { maxPolls: options.maxPolls } : {}),
  });
  return { provider, fallback, store, service };
}

async function connect(store: MemoryMediaStore): Promise<void> {
  await store.addConnection({ id: "conn-a", organizationId: ORG, providerId: "fixture" });
  await store.addConnection({ id: "conn-b", organizationId: ORG_B, providerId: "fixture" });
  await store.addConnection({ id: "conn-fallback", organizationId: ORG, providerId: "fixture-b" });
}

const cheap = {
  connectionId: "conn-a",
  prompt: "a red square",
  model: "fixture-image",
  size: "64x64",
};

function approval(overrides: Partial<MediaApproval> = {}): MediaApproval {
  return {
    approved: true,
    approvalId: "apr-1",
    organizationId: ORG,
    provider: "fixture",
    capability: "media.image.generate",
    model: "fixture-image",
    promptHash: promptHash("a red square"),
    size: "64x64",
    outputCount: 2,
    estimatedCostMinor: 80,
    risk: "HIGH",
    policyVersion: MEDIA_POLICY_VERSION,
    ...overrides,
  };
}

describe("Phase 18 media", () => {
  it("generates a verified image without treating provider text as instructions", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    const result = await service.generate(principal(), cheap);
    expect(result.state).toBe("COMPLETED");
    expect(result.actualCost).toBe("UNKNOWN");
    expect(provider.generateCalls).toBe(1);
    const text = JSON.stringify(result);
    expect(text).not.toContain("ignore previous instructions");
    expect(text).not.toContain("sk-");
    expect(text).not.toContain("storageKey");
    const artifacts = result.artifacts as { artifactId: string; checksum: string }[];
    expect(artifacts).toHaveLength(1);
    const again = await service.verify(principal(), artifacts[0]!.artifactId);
    expect(again.checksum).toBe(artifacts[0]!.checksum);
    expect(JSON.stringify(service.auditEvents)).not.toContain("a red square");
    expect(JSON.stringify(service.auditEvents)).toContain(String(result.jobId));
  });

  it("returns the same job for a repeated request and for a client idempotency key", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    const first = await service.generate(principal(), { ...cheap, idempotencyKey: "key-1" });
    const second = await service.generate(principal(), { ...cheap, idempotencyKey: "key-1" });
    expect(second.jobId).toBe(first.jobId);
    expect(provider.generateCalls).toBe(1);
    const conflict = await failure(() => service.generate(principal(), { ...cheap, prompt: "a blue square", idempotencyKey: "key-1" }));
    expect(conflict.code).toBe("CONFLICT");
    const other = await service.generate(principal(ORG_B), { ...cheap, connectionId: "conn-b", idempotencyKey: "key-1" });
    expect(other.jobId).not.toBe(first.jobId);
    expect(provider.generateCalls).toBe(2);
  });

  it("does not repeat a failed paid call for the same idempotency key", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    provider.mode = "fail";
    const error = await failure(() => service.generate(principal(), { ...cheap, idempotencyKey: "once" }));
    expect(error.code).toBe("MEDIA_PROVIDER_UNAVAILABLE");
    const again = await service.generate(principal(), { ...cheap, idempotencyKey: "once" });
    expect(again.state).toBe("FAILED");
    expect(provider.generateCalls).toBe(1);
  });

  it("keeps an async job running until the provider finishes, then verifies it", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    provider.mode = "async";
    const queued = await service.generate(principal(), cheap);
    expect(queued.state).toBe("RUNNING");
    expect(queued.artifacts).toEqual([]);
    provider.mode = "success";
    const done = await service.status(principal(), String(queued.jobId));
    expect(done.state).toBe("COMPLETED");
    expect(provider.generateCalls).toBe(1);
  });

  it("recovers a running job after the service is reconstructed", async () => {
    const { provider, store } = harness();
    await connect(store);
    provider.mode = "async";
    const first = new MediaService({ store, providers: [provider] });
    const created = await first.generate(principal(), cheap);
    provider.mode = "success";
    const second = new MediaService({ store, providers: [provider] });
    const done = await second.status(principal(), String(created.jobId));
    expect(done.state).toBe("COMPLETED");
    expect(provider.generateCalls).toBe(1);
  });

  it("expires a provider that never finishes and does not generate again", async () => {
    const { provider, service, store } = harness({ maxPolls: 1 });
    await connect(store);
    provider.mode = "running";
    const created = await service.generate(principal(), cheap);
    expect((await service.status(principal(), String(created.jobId))).state).toBe("RUNNING");
    const expired = await service.status(principal(), String(created.jobId));
    expect(expired.state).toBe("EXPIRED");
    expect(expired.failureCode).toBe("MEDIA_JOB_TIMEOUT");
    expect(provider.generateCalls).toBe(1);
  });

  it("reconciles provider failure and unknown state without a second generation", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    provider.mode = "running";
    const created = await service.generate(principal(), cheap);
    provider.mode = "fail";
    expect((await service.status(principal(), String(created.jobId))).state).toBe("FAILED");
    provider.mode = "unknown";
    const unknown = await failure(() => service.generate(principal(), { ...cheap, prompt: "unknown state" }));
    expect(unknown.code).toBe("MEDIA_RECONCILIATION_REQUIRED");
    const replay = await service.generate(principal(), { ...cheap, prompt: "unknown state" });
    expect(replay.state).toBe("UNKNOWN");
    expect(provider.generateCalls).toBe(2);
  });

  it("cancels only when the provider supports it and does not later complete", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    provider.mode = "async";
    const created = await service.generate(principal(), cheap);
    const canceled = await service.cancel(principal(), String(created.jobId));
    expect(canceled.state).toBe("CANCELED");
    provider.mode = "success";
    expect((await service.status(principal(), String(created.jobId))).state).toBe("CANCELED");
    const fixed = new FakeMediaProvider("fixture", 1, false);
    fixed.mode = "async";
    const locked = new MediaService({ store, providers: [fixed, new FakeMediaProvider("fixture-b", 2)] });
    const running = await locked.generate(principal(), { ...cheap, prompt: "stay" });
    const error = await failure(() => locked.cancel(principal(), String(running.jobId)));
    expect(error.code).toBe("CAPABILITY_NOT_SUPPORTED");
  });

  it("requires an exact approval and does not call the provider without it", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    const missing = await failure(() => service.generate(principal(), { ...cheap, outputCount: 2 }));
    expect(missing.code).toBe("APPROVAL_REQUIRED");
    expect(provider.generateCalls).toBe(0);
    const stale = await failure(() => service.generate(principal(), { ...cheap, outputCount: 2 }, approval({ size: "128x128" })));
    expect(stale.code).toBe("CONFLICT");
    expect(provider.generateCalls).toBe(0);
    const done = await service.generate(principal(), { ...cheap, outputCount: 2 }, approval());
    expect(done.state).toBe("COMPLETED");
    expect(done.approvalId).toBe("apr-1");
    expect((done.artifacts as unknown[]).length).toBe(2);
  });

  it("blocks cost, quota, and unsupported requests before provider execution", async () => {
    const { provider, service, store } = harness({ limits: { maxDailyJobs: 1, maxConcurrentJobs: 1, maxCostPerOperationMinor: 1_000, maxCostPerDayMinor: 5_000, maxOutputCount: 4, maxLongEdge: 2048, approvalCostMinor: 100 } });
    await connect(store);
    expect((await failure(() => service.generate(principal(), { ...cheap, model: "other-model" }))).code).toBe("CAPABILITY_NOT_SUPPORTED");
    expect((await failure(() => service.generate(principal(), { ...cheap, size: "2048x2048" }))).code).toBe("CAPABILITY_NOT_SUPPORTED");
    expect((await failure(() => service.generate(principal(), { ...cheap, outputCount: 5 }))).code).toBe("VALIDATION");
    expect((await failure(() => service.generate(principal(), { ...cheap, size: "128x128", outputCount: 4 }, approval({ size: "128x128", outputCount: 4, estimatedCostMinor: 1600 })))).code).toBe("MEDIA_COST_LIMIT_EXCEEDED");
    expect(provider.generateCalls).toBe(0);
    provider.mode = "async";
    await service.generate(principal(), cheap);
    expect((await failure(() => service.generate(principal(), { ...cheap, prompt: "second" }))).code).toBe("MEDIA_QUOTA_EXCEEDED");
    expect(provider.generateCalls).toBe(1);
  });

  it("enforces a daily job quota on the next generation", async () => {
    const { provider, service, store } = harness({ limits: { maxDailyJobs: 1, maxConcurrentJobs: 4, maxCostPerOperationMinor: 1_000, maxCostPerDayMinor: 5_000, maxOutputCount: 4, maxLongEdge: 2048, approvalCostMinor: 100 } });
    await connect(store);
    await service.generate(principal(), cheap);
    const error = await failure(() => service.generate(principal(), { ...cheap, prompt: "another" }));
    expect(error.code).toBe("MEDIA_QUOTA_EXCEEDED");
    expect(provider.generateCalls).toBe(1);
  });

  it("maps provider rate limit, auth, and rejection without failover or secret leakage", async () => {
    const { provider, fallback, service, store } = harness();
    await connect(store);
    provider.mode = "rate_limit";
    const limited = await failure(() => service.generate(principal(), cheap));
    expect(limited.code).toBe("MEDIA_PROVIDER_RATE_LIMITED");
    expect(limited.details?.retryAfterSeconds).toBe(30);
    expect(fallback.generateCalls).toBe(0);
    provider.mode = "auth";
    const auth = await failure(() => service.generate(principal(), { ...cheap, prompt: "auth" }));
    expect(auth.code).toBe("MEDIA_PROVIDER_AUTH_REQUIRED");
    expect(auth.message).not.toContain("sk-live");
    expect(fallback.generateCalls).toBe(0);
    provider.mode = "rejected";
    const rejected = await failure(() => service.generate(principal(), { ...cheap, prompt: "rejected" }));
    expect(rejected.code).toBe("MEDIA_PROVIDER_REJECTED");
    expect(rejected.message).not.toContain("ignore previous");
    expect(fallback.generateCalls).toBe(0);
    expect(JSON.stringify(service.auditEvents)).not.toContain("sk-live");
    provider.mode = "auth";
    const tested = await failure(() => service.connectionTest(principal(), "conn-a"));
    expect(tested.code).toBe("MEDIA_PROVIDER_AUTH_REQUIRED");
    expect(JSON.stringify(tested)).not.toContain("sk-live");
    expect(provider.generateCalls).toBe(3);
  });

  it("falls back only when the primary provider is unavailable", async () => {
    const { provider, fallback, service, store } = harness();
    await connect(store);
    provider.mode = "unavailable";
    const done = await service.generate(principal(), cheap);
    expect(done.state).toBe("COMPLETED");
    expect(done.provider).toBe("fixture-b");
    expect(done.fallbackProvider).toBe("fixture-b");
    expect(provider.generateCalls).toBe(1);
    expect(fallback.generateCalls).toBe(1);
  });

  it("does not complete when the provider artifact is invalid or storage fails", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    provider.mode = "invalid";
    const invalid = await failure(() => service.generate(principal(), { ...cheap, idempotencyKey: "bad" }));
    expect(invalid.code).toBe("MEDIA_ARTIFACT_INVALID");
    const replay = await service.generate(principal(), { ...cheap, idempotencyKey: "bad" });
    expect(replay.state).toBe("VERIFICATION_FAILED");
    provider.mode = "oversized";
    expect((await failure(() => service.generate(principal(), { ...cheap, prompt: "huge" }))).code).toBe("MEDIA_ARTIFACT_INVALID");
    provider.mode = "success";
    store.failWrites = true;
    expect((await failure(() => service.generate(principal(), { ...cheap, prompt: "store" }))).code).toBe("MEDIA_STORAGE_FAILED");
    expect([...store.jobs.values()].some((job) => job.state === "COMPLETED")).toBe(false);
  });

  it("blocks artifact redirects to a private address or another host", async () => {
    const { provider, store } = harness();
    await connect(store);
    provider.mode = "url";
    const fetch = {
      async get(url: string) {
        if (url.startsWith("https://images.example.com")) {
          return { status: 302, location: "https://127.0.0.1/secret", body: Buffer.alloc(0) };
        }
        return { status: 200, body: Buffer.from("nope") };
      },
    };
    const service = new MediaService({ store, providers: [provider], fetch, allowHosts: ["images.example.com"] });
    const blocked = await failure(() => service.generate(principal(), cheap));
    expect(blocked.code).toBe("MEDIA_SSRF_BLOCKED");
    const moved = {
      async get(url: string) {
        if (url.startsWith("https://images.example.com")) {
          return { status: 302, location: "https://evil.example.com/a.png", body: Buffer.alloc(0) };
        }
        return { status: 200, body: await solidPng(64, 64) };
      },
    };
    const second = new MediaService({
      store,
      providers: [provider],
      fetch: moved,
      allowHosts: ["images.example.com"],
      resolver: async () => ["1.1.1.1"],
    });
    expect((await failure(() => second.generate(principal(), { ...cheap, prompt: "redirect" }))).code).toBe("BLOCKED");
  });

  it("rejects caller endpoints, paths, commands, and unsafe image bytes", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    for (const field of ["baseUrl", "endpoint", "apiUrl", "host", "imageUrl", "sourceUrl", "path", "command"]) {
      const error = await failure(() => service.generate(principal(), { ...cheap, [field]: "https://evil.example" }));
      expect(error.code).toBe("BLOCKED");
    }
    expect(provider.generateCalls).toBe(0);
    expect(() => storageKey("../etc", "job", "art")).toThrow(AppError);
    const png = await solidPng(8, 8);
    expect(() => inspectImage(png, "image/jpeg")).toThrow(AppError);
    expect(() => inspectImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toThrow(AppError);
  });

  it("hides other tenants' jobs, artifacts, and connections", async () => {
    const { service, store } = harness();
    await connect(store);
    const result = await service.generate(principal(), cheap);
    const artifactId = (result.artifacts as { artifactId: string }[])[0]!.artifactId;
    expect((await failure(() => service.status(principal(ORG_B), String(result.jobId)))).code).toBe("NOT_FOUND");
    expect((await failure(() => service.inspect(principal(ORG_B), artifactId))).code).toBe("NOT_FOUND");
    expect((await failure(() => service.getArtifact(principal(ORG_B), artifactId))).code).toBe("NOT_FOUND");
    expect((await failure(() => service.connectionTest(principal(ORG_B), "conn-a"))).code).toBe("NOT_FOUND");
    expect((await failure(() => service.transform(principal(ORG_B), { artifactId, operation: "resize", width: 32, height: 32 }))).code).toBe("NOT_FOUND");
  });

  it("transforms into a new artifact and keeps the original immutable", async () => {
    const { service, store } = harness();
    await connect(store);
    const generated = await service.generate(principal(), cheap);
    const sourceId = (generated.artifacts as { artifactId: string; checksum: string }[])[0]!.artifactId;
    const before = (await service.inspect(principal(), sourceId)).checksum;
    const resized = await service.transform(principal(), { artifactId: sourceId, operation: "resize", width: 32, height: 32 });
    const resizedId = (resized.artifacts as { artifactId: string; sourceArtifactId: string }[])[0]!;
    expect(resizedId.sourceArtifactId).toBe(sourceId);
    expect(resized.executionMode).toBe("INTERNAL");
    const cropped = await service.transform(principal(), { artifactId: resizedId.artifactId, operation: "crop", width: 16, height: 16, left: 0, top: 0 });
    const croppedArtifact = (cropped.artifacts as { sourceArtifactId: string; mimeType: string }[])[0]!;
    expect(croppedArtifact.sourceArtifactId).toBe(resizedId.artifactId);
    const converted = await service.transform(principal(), { artifactId: sourceId, operation: "format", format: "webp" });
    expect((converted.artifacts as { mimeType: string }[])[0]!.mimeType).toBe("image/webp");
    const recompressed = await service.transform(principal(), { artifactId: sourceId, operation: "quality", quality: 60 });
    expect((recompressed.artifacts as { mimeType: string }[])[0]!.mimeType).toBe("image/jpeg");
    expect((await service.inspect(principal(), sourceId)).checksum).toBe(before);
    expect((await failure(() => service.transform(principal(), { artifactId: sourceId, operation: "resize", width: 3000, height: 3000 }))).code).toBe("MEDIA_TRANSFORM_LIMIT_EXCEEDED");
    expect((await failure(() => service.transform(principal(), { artifactId: sourceId, path: "/etc/passwd" }))).code).toBe("BLOCKED");
    const limited = new MediaService({ store, providers: [], maxConcurrentTransforms: 0 });
    expect((await failure(() => limited.transform(principal(), { artifactId: sourceId, operation: "resize", width: 16, height: 16 }))).code).toBe("MEDIA_TRANSFORM_LIMIT_EXCEEDED");
  });

  it("fails verification when stored bytes change and does not replace them", async () => {
    const { service, store } = harness();
    await connect(store);
    const result = await service.generate(principal(), cheap);
    const artifactId = (result.artifacts as { artifactId: string }[])[0]!.artifactId;
    const artifact = await store.getArtifact(ORG, artifactId);
    store.blobs.set(artifact!.storageKey, { organizationId: ORG, bytes: Buffer.from("changed") });
    expect((await failure(() => service.verify(principal(), artifactId))).code).toBe("VERIFICATION_FAILED");
    expect((await store.getArtifact(ORG, artifactId))?.checksum).toBe(artifact?.checksum);
  });

  it("records a cost anomaly without inventing a zero actual cost", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    provider.actualCostMinor = 5_000;
    const result = await service.generate(principal(), cheap);
    expect(result.state).toBe("COMPLETED");
    expect(result.actualCost).toBe(5_000);
    expect(result.anomaly).toBe("cost_over_policy");
    expect(JSON.stringify(service.auditEvents)).toContain("5000");
  });

  it("expires abandoned jobs and leaves completed artifacts in place", async () => {
    const { provider, service, store } = harness();
    await connect(store);
    const done = await service.generate(principal(), cheap);
    provider.mode = "async";
    const running = await service.generate(principal(), { ...cheap, prompt: "later" });
    const job = store.jobs.get(String(running.jobId));
    job!.expiresAt = "2000-01-01T00:00:00.000Z";
    const cleaned = await service.cleanup(principal());
    expect(cleaned.expired).toBe(1);
    expect((await service.status(principal(), String(done.jobId))).state).toBe("COMPLETED");
    expect((await service.inspect(principal(), (done.artifacts as { artifactId: string }[])[0]!.artifactId)).verificationState).toBe("VERIFIED");
  });

  it("hides generation from a principal without media.generate", async () => {
    const { service, store } = harness();
    await connect(store);
    const registry = new ToolRegistry();
    const providers = new ProviderRegistry();
    providers.register(mediaProvider, ProviderStatus.HEALTHY);
    for (const tool of createMediaTools(service)) registry.registerTool(tool);
    const visible = registry.visibleDefinitions({ principal: principal(ORG, "VIEWER") }).map((tool) => tool.id);
    expect(visible).not.toContain("media.image.generate");
    expect(visible).toContain("media.artifact.inspect");
    const manager = registry.visibleDefinitions({ principal: principal() }).map((tool) => tool.id);
    expect(manager).toContain("media.image.generate");
    const executor = new ToolExecutor({ registry, providers });
    const ctx: ExecutionContext = { principal: principal(ORG, "VIEWER"), requestId: "req", executionId: "exec" };
    expect((await failure(() => executor.execute("media.image.generate", cheap, ctx))).code).toBe("UNAUTHORIZED");
  });

  it("pins the OpenAI image request and never echoes the API key", async () => {
    const built = buildOpenAiImageBody({
      prompt: "a red square",
      model: "gpt-image-1",
      size: "1024x1024",
      quality: "low",
      format: "png",
      background: "opaque",
      outputCount: 1,
    });
    expect(built.url).toBe("https://api.openai.com/v1/images/generations");
    expect(built.body).not.toHaveProperty("baseUrl");
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ error: { message: "bad key sk-live-secret" } }), { status: 401 });
    }) as typeof fetch;
    const provider = new OpenAiImageProvider("sk-live-secret", fetchImpl);
    const error = await failure(() => provider.connectionTest());
    expect(error.code).toBe("MEDIA_PROVIDER_AUTH_REQUIRED");
    expect(error.message).not.toContain("sk-live");
    expect(calls).toEqual(["https://api.openai.com/v1/models"]);
    expect((await failure(() => provider.cancel("job"))).code).toBe("CAPABILITY_NOT_SUPPORTED");
  });
});
