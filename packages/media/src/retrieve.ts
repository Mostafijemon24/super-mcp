import { AppError, Errors } from "@super-mcp/core";
import { assertSafeUrl, type SafeUrlOptions } from "@super-mcp/security";
import { MAX_IMAGE_BYTES } from "./image.js";

export interface ArtifactResponse {
  readonly status: number;
  readonly location?: string;
  readonly body: Buffer;
}

export interface ArtifactFetch {
  get(url: string): Promise<ArtifactResponse>;
}

const MAX_HOPS = 4;

/**
 * Download a provider artifact URL. Every hop is SSRF-checked again.
 * A redirect onto another host is rejected even when that host is public.
 */
export async function retrieveArtifact(url: string, fetch: ArtifactFetch, ssrf: SafeUrlOptions = {}): Promise<Buffer> {
  let current = url;
  let originHost: string | undefined;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    let parsed: URL;
    try {
      parsed = await assertSafeUrl(current, ssrf);
    } catch (error) {
      const reason = error instanceof AppError ? error.details?.reason : undefined;
      if (reason === "private_ip" || reason === "loopback") throw Errors.mediaSsrfBlocked();
      throw Errors.mediaSsrfBlocked("Media artifact URL is not allowed");
    }
    if (!originHost) originHost = parsed.hostname;
    else if (parsed.hostname !== originHost) throw Errors.blocked("Artifact redirect left the provider host");
    const response = await fetch.get(parsed.toString());
    if (response.status >= 300 && response.status < 400) {
      if (!response.location) throw Errors.mediaArtifactInvalid("Artifact redirect is incomplete");
      current = new URL(response.location, parsed).toString();
      continue;
    }
    if (response.status !== 200) throw Errors.mediaArtifactInvalid("Artifact download failed");
    if (response.body.length > MAX_IMAGE_BYTES) throw Errors.mediaArtifactInvalid("Image exceeds the size limit");
    return response.body;
  }
  throw Errors.mediaSsrfBlocked("Artifact redirect limit exceeded");
}
