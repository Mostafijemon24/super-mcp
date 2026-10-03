import { ProviderStatus } from "@super-mcp/core";

/** §52 — provider metadata. */
export interface ProviderDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly category: string;
  readonly capabilities: readonly string[];
  readonly requiredCredentials?: readonly string[];
  readonly documentation?: string;
}

export interface ProviderEntry extends ProviderDefinition {
  status: ProviderStatus;
  /** Optional live health probe returning the current status. */
  readonly healthProbe?: () => Promise<ProviderStatus>;
}

/**
 * ProviderRegistry (§51–55). Tracks available providers, their health, and the
 * capabilities they offer. Provider ROUTING (§55) can pick among providers for a
 * capability, but explicit user selection always wins.
 */
export class ProviderRegistry {
  private readonly providers = new Map<string, ProviderEntry>();

  register(def: ProviderDefinition, status: ProviderStatus = ProviderStatus.HEALTHY): void {
    this.providers.set(def.id, { ...def, status });
  }

  get(id: string): ProviderEntry | undefined {
    return this.providers.get(id);
  }

  list(): ProviderEntry[] {
    return [...this.providers.values()];
  }

  enable(id: string): void {
    const p = this.providers.get(id);
    if (p) p.status = ProviderStatus.HEALTHY;
  }

  disable(id: string): void {
    const p = this.providers.get(id);
    if (p) p.status = ProviderStatus.DISABLED;
  }

  /** §53 — resolve live health, using a probe when available. */
  async health(id: string): Promise<ProviderStatus> {
    const p = this.providers.get(id);
    if (!p) return ProviderStatus.UNAVAILABLE;
    if (p.healthProbe) {
      p.status = await p.healthProbe();
    }
    return p.status;
  }

  /** §54–55 — providers that advertise a capability, healthy first. */
  providersFor(capability: string): ProviderEntry[] {
    return this.list()
      .filter((p) => p.capabilities.includes(capability))
      .sort((a, b) => Number(b.status === ProviderStatus.HEALTHY) - Number(a.status === ProviderStatus.HEALTHY));
  }

  isUsable(id: string): boolean {
    const p = this.providers.get(id);
    if (!p) return false;
    return p.status === ProviderStatus.HEALTHY || p.status === ProviderStatus.DEGRADED;
  }
}
