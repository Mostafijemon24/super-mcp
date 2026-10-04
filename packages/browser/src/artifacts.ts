import { prefixedId } from "@super-mcp/core";

export type ArtifactKind = "screenshot" | "download" | "upload";

export interface BrowserArtifact {
  readonly id: string;
  readonly organizationId: string;
  readonly sessionId: string;
  readonly kind: ArtifactKind;
  readonly mime: string;
  readonly filename: string;
  readonly bytes: Buffer;
  readonly expiresAt: number;
}

/**
 * In-memory artifact store. Bytes never leave the owning organization.
 * Session close drops every artifact that session created.
 */
export class ArtifactStore {
  private readonly artifacts = new Map<string, BrowserArtifact>();

  put(input: Omit<BrowserArtifact, "id">): BrowserArtifact {
    const artifact: BrowserArtifact = { ...input, id: prefixedId("bart") };
    this.artifacts.set(artifact.id, artifact);
    return artifact;
  }

  get(organizationId: string, id: string, now: number): BrowserArtifact | undefined {
    const artifact = this.artifacts.get(id);
    if (!artifact || artifact.organizationId !== organizationId) return undefined;
    if (artifact.expiresAt <= now) {
      this.artifacts.delete(id);
      return undefined;
    }
    return artifact;
  }

  deleteSession(sessionId: string): void {
    for (const [id, artifact] of this.artifacts) {
      if (artifact.sessionId === sessionId) this.artifacts.delete(id);
    }
  }
}
