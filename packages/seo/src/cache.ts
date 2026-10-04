/**
 * Tenant-isolated SEO cache (§42, §61).
 *
 * SEO data (PageSpeed, Search Console, fetched pages) is expensive, so results
 * may be cached. The cache key ALWAYS embeds the organization id, so Org A can
 * never receive Org B's cached result (§61 — tested explicitly). Every entry
 * records when it was fetched and its TTL, so callers can mark stale data (§43).
 */

export interface CacheEntry<T> {
  readonly value: T;
  readonly fetchedAt: string;
  readonly ttlMs: number;
}

export interface CachedResult<T> {
  readonly value: T;
  readonly fetchedAt: string;
  readonly stale: boolean;
  readonly fromCache: boolean;
}

export interface TenantCacheOptions {
  readonly now?: () => number;
  readonly maxEntries?: number;
}

/**
 * A simple in-memory, tenant-partitioned cache. (Persistent SEO caching would use
 * a dedicated RLS-backed table; Phase 10 keeps it in-memory to avoid an unneeded
 * migration while still proving tenant isolation of cache keys.)
 */
export class TenantCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(options: TenantCacheOptions = {}) {
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? 1000;
  }

  /**
   * Build a tenant-safe cache key. The organization id is ALWAYS the first
   * component; `parts` identify the provider/resource/query within that tenant.
   */
  static key(organizationId: string, ...parts: string[]): string {
    return [`org:${organizationId}`, ...parts].join("|");
  }

  get<T>(key: string): CachedResult<T> | undefined {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry) return undefined;
    const age = this.now() - new Date(entry.fetchedAt).getTime();
    const stale = age > entry.ttlMs;
    return { value: entry.value, fetchedAt: entry.fetchedAt, stale, fromCache: true };
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    if (this.store.size >= this.maxEntries) {
      // Evict oldest insertion (Map preserves insertion order).
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, fetchedAt: new Date(this.now()).toISOString(), ttlMs });
  }

  /** Fetch-through helper: return fresh cache, else call `loader` and cache it. */
  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
  ): Promise<CachedResult<T>> {
    const existing = this.get<T>(key);
    if (existing && !existing.stale) return existing;
    const value = await loader();
    this.set(key, value, ttlMs);
    return { value, fetchedAt: new Date(this.now()).toISOString(), stale: false, fromCache: false };
  }

  clear(): void {
    this.store.clear();
  }
}
