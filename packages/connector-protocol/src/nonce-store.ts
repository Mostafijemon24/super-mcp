/**
 * Replay protection: a nonce may be accepted at most once within the skew
 * window. Production connectors persist this (WP transients / object cache);
 * the gateway side uses an in-memory store with TTL eviction.
 */
export interface NonceStore {
  /** Returns true if the nonce was unseen and is now reserved; false if replay. */
  reserve(nonce: string, ttlSeconds: number): Promise<boolean>;
}

export class InMemoryNonceStore implements NonceStore {
  private readonly seen = new Map<string, number>();

  async reserve(nonce: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    this.evict(now);
    if (this.seen.has(nonce)) return false;
    this.seen.set(nonce, now + ttlSeconds * 1000);
    return true;
  }

  private evict(now: number): void {
    for (const [nonce, expiresAt] of this.seen) {
      if (expiresAt <= now) this.seen.delete(nonce);
    }
  }
}
