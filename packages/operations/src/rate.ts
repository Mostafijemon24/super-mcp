import type { OperationsConfig } from "./config.js";

interface Bucket {
  tokens: number;
  updatedAt: number;
}

/**
 * Token bucket. Tokens never accumulate above the configured burst,
 * so a quiet hour cannot become an unlimited spike.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly config: OperationsConfig) {}

  take(keys: readonly string[], now: number): boolean {
    if (keys.some((key) => !this.available(key, now))) return false;
    for (const key of keys) this.consume(key, now);
    return true;
  }

  keysFor(input: {
    organizationId: string;
    actorId: string;
    provider: string;
    connectionId?: string | null;
    capabilityId: string;
  }): string[] {
    return [
      "global",
      `org:${input.organizationId}`,
      `actor:${input.actorId}`,
      `provider:${input.provider}`,
      `connection:${input.connectionId ?? "none"}`,
      `capability:${input.capabilityId}`,
    ];
  }

  private available(key: string, now: number): boolean {
    return this.refill(key, now) >= 1;
  }

  private consume(key: string, now: number): void {
    const bucket = this.buckets.get(key) ?? { tokens: this.config.burst, updatedAt: now };
    bucket.tokens = Math.min(this.config.burst, this.refill(key, now)) - 1;
    bucket.updatedAt = now;
    this.buckets.set(key, bucket);
  }

  private refill(key: string, now: number): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return this.config.burst;
    const elapsed = Math.max(0, now - bucket.updatedAt);
    const refilled = bucket.tokens + (elapsed / this.config.rateWindowMs) * this.config.rateLimit;
    return Math.min(this.config.burst, refilled);
  }
}

interface CircuitState {
  count: number;
  openUntil: number;
}

export class CircuitBreaker {
  private readonly states = new Map<string, CircuitState>();

  constructor(private readonly config: OperationsConfig) {}

  open(provider: string, now: number): boolean {
    const state = this.states.get(provider);
    return Boolean(state && state.openUntil > now);
  }

  success(provider: string): void {
    this.states.delete(provider);
  }

  failure(provider: string, now: number): void {
    const state = this.states.get(provider) ?? { count: 0, openUntil: 0 };
    if (state.openUntil > now) return;
    state.count += 1;
    if (state.count >= this.config.circuitFailures) {
      state.openUntil = now + this.config.circuitOpenMs;
      state.count = 0;
    }
    this.states.set(provider, state);
  }
}

export function backoffMs(attempt: number, seed: number): number {
  const exp = Math.min(10_000, 100 * 2 ** Math.max(0, attempt - 1));
  const jitter = ((seed + attempt * 17) % 50) / 100;
  return Math.floor(exp * (0.5 + jitter));
}
