import { Errors } from "@super-mcp/core";
import { findModel, priceOf } from "./provider.js";
import type { GenerateRequest, ImageFormat, MediaModelSpec, MediaProvider, ProviderJobResult } from "./types.js";

/** Official host. Callers cannot replace it. */
export const OPENAI_IMAGE_HOST = "api.openai.com";

export const OPENAI_IMAGE_MODEL: MediaModelSpec = {
  id: "gpt-image-1",
  mediaType: "image",
  operations: ["generate"],
  sizes: ["1024x1024", "1536x1024", "1024x1536"],
  formats: ["png", "jpeg", "webp"],
  qualities: ["low", "medium", "high"],
  backgrounds: ["opaque", "transparent"],
  maxOutputs: 4,
  supportsAsync: false,
  priceMinor: {
    "1024x1024": { low: 2, medium: 4, high: 16 },
    "1536x1024": { low: 3, medium: 6, high: 24 },
    "1024x1536": { low: 3, medium: 6, high: 24 },
  },
};

export interface OpenAiImageBody {
  readonly model: string;
  readonly prompt: string;
  readonly size: string;
  readonly n: number;
  readonly quality: string;
  readonly output_format: ImageFormat;
  readonly background: string;
}

/** Typed request body. No caller endpoint, model server, or extra provider fields. */
export function buildOpenAiImageBody(request: GenerateRequest): { readonly url: string; readonly body: OpenAiImageBody } {
  return {
    url: `https://${OPENAI_IMAGE_HOST}/v1/images/generations`,
    body: {
      model: request.model,
      prompt: request.prompt,
      size: request.size,
      n: request.outputCount,
      quality: request.quality,
      output_format: request.format,
      background: request.background,
    },
  };
}

/**
 * OpenAI image adapter. Connection tests list models. They do not generate an image.
 * The API key is used only on the outbound request and is never returned.
 */
export class OpenAiImageProvider implements MediaProvider {
  readonly id = "openai-images";
  readonly priority = 10;
  readonly models = [OPENAI_IMAGE_MODEL];
  readonly supportsCancel = false;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  estimate(request: GenerateRequest): number {
    return priceOf(findModel(this, request.model), request);
  }

  async connectionTest(): Promise<{ ok: true }> {
    if (!this.apiKey) throw Errors.mediaProviderAuthRequired();
    const response = await this.fetchImpl(`https://${OPENAI_IMAGE_HOST}/v1/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${this.apiKey}` },
    });
    if (response.status === 401 || response.status === 403) throw Errors.mediaProviderAuthRequired();
    if (response.status === 429) throw Errors.mediaProviderRateLimited();
    if (!response.ok) throw Errors.mediaProviderUnavailable();
    return { ok: true };
  }

  async generate(request: GenerateRequest): Promise<ProviderJobResult> {
    const built = buildOpenAiImageBody(request);
    const response = await this.fetchImpl(built.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(built.body),
    });
    if (response.status === 401 || response.status === 403) throw Errors.mediaProviderAuthRequired();
    if (response.status === 429) throw Errors.mediaProviderRateLimited();
    if (response.status === 400) throw Errors.mediaProviderRejected();
    if (!response.ok) throw Errors.mediaProviderUnavailable();
    const payload = await response.json() as { data?: { b64_json?: string; url?: string }[] };
    const artifacts = (payload.data ?? []).map((item) => {
      if (item.b64_json) return { bytes: Buffer.from(item.b64_json, "base64"), mimeType: `image/${request.format}` };
      if (item.url) return { url: item.url, mimeType: `image/${request.format}` };
      return { mimeType: `image/${request.format}` };
    });
    return { providerJobId: "openai-sync", state: "COMPLETED", artifacts };
  }

  async getJob(providerJobId: string): Promise<ProviderJobResult> {
    return { providerJobId, state: "UNKNOWN" };
  }

  async cancel(_providerJobId: string): Promise<void> {
    throw Errors.capabilityNotSupported("This media provider cannot cancel a job");
  }
}
