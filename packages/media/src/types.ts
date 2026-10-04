export const MEDIA_POLICY_VERSION = "media-policy-1";

export const IMAGE_FORMATS = ["png", "jpeg", "webp"] as const;
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

export const JOB_STATES = [
  "CREATED",
  "VALIDATING",
  "APPROVAL_REQUIRED",
  "APPROVED",
  "QUEUED",
  "RUNNING",
  "VERIFYING",
  "COMPLETED",
  "FAILED",
  "CANCELED",
  "EXPIRED",
  "VERIFICATION_FAILED",
  "UNKNOWN",
] as const;
export type JobState = (typeof JOB_STATES)[number];

export const TERMINAL_STATES: readonly JobState[] = [
  "COMPLETED",
  "FAILED",
  "CANCELED",
  "EXPIRED",
  "VERIFICATION_FAILED",
];

export interface MediaModelSpec {
  readonly id: string;
  readonly mediaType: "image";
  readonly operations: readonly ("generate")[];
  readonly sizes: readonly string[];
  readonly formats: readonly ImageFormat[];
  readonly qualities: readonly string[];
  readonly backgrounds: readonly string[];
  readonly maxOutputs: number;
  readonly supportsAsync: boolean;
  /** Integer minor units for one image at this size and quality. */
  readonly priceMinor: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface GenerateRequest {
  readonly prompt: string;
  readonly model: string;
  readonly size: string;
  readonly quality: string;
  readonly format: ImageFormat;
  readonly background: string;
  readonly outputCount: number;
}

export interface ProviderArtifactPayload {
  readonly bytes?: Buffer;
  readonly url?: string;
  readonly mimeType: string;
}

export type ProviderJobState =
  | "QUEUED"
  | "RUNNING"
  | "COMPLETED"
  | "FAILED"
  | "UNKNOWN"
  | "REJECTED"
  | "RATE_LIMITED"
  | "AUTH_REQUIRED"
  | "UNAVAILABLE";

export interface ProviderJobResult {
  readonly providerJobId: string;
  readonly state: ProviderJobState;
  readonly artifacts?: readonly ProviderArtifactPayload[];
  readonly actualCostMinor?: number;
  readonly retryAfterSeconds?: number;
  /** Ignored as data. Never executed. */
  readonly message?: string;
}

export interface MediaProvider {
  readonly id: string;
  readonly priority: number;
  readonly models: readonly MediaModelSpec[];
  readonly supportsCancel: boolean;
  connectionTest(): Promise<{ readonly ok: true }>;
  estimate(request: GenerateRequest): number;
  generate(request: GenerateRequest): Promise<ProviderJobResult>;
  getJob(providerJobId: string): Promise<ProviderJobResult>;
  cancel(providerJobId: string): Promise<void>;
}

export interface MediaConnection {
  readonly id: string;
  readonly organizationId: string;
  readonly providerId: string;
}

export interface JobRecord {
  id: string;
  organizationId: string;
  actorId: string;
  capability: string;
  providerId: string;
  fallbackProviderId?: string;
  fallbackReason?: string;
  providerJobId?: string;
  model: string;
  state: JobState;
  promptHash: string;
  fingerprint: string;
  size: string;
  quality: string;
  format: string;
  background: string;
  outputCount: number;
  estimatedCostMinor: number;
  actualCostMinor: number | null;
  approvalId?: string;
  idempotencyKey?: string;
  policyVersion: string;
  failureCode?: string;
  anomaly?: string;
  polls: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface ArtifactRecord {
  id: string;
  organizationId: string;
  jobId: string;
  sourceArtifactId?: string;
  mediaType: "image";
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  checksum: string;
  storageKey: string;
  verificationState: "VERIFIED" | "FAILED";
  createdAt: string;
  expiresAt: string;
}

export interface MediaApproval {
  readonly approved?: boolean;
  readonly approvalId?: string;
  readonly organizationId?: string;
  readonly provider?: string;
  readonly capability?: string;
  readonly model?: string;
  readonly promptHash?: string;
  readonly size?: string;
  readonly outputCount?: number;
  readonly estimatedCostMinor?: number;
  readonly risk?: string;
  readonly policyVersion?: string;
}
