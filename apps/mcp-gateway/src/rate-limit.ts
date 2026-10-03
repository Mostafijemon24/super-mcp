import { env } from "@super-mcp/core";

/**
 * Edge rate limiting for the unauthenticated connector endpoints (Phase 8.5).
 *
 * The pairing endpoint is intentionally unauthenticated (the one-time token is
 * the credential), so it MUST be protected at the edge against brute force and
 * abuse: per-IP request limits, failed-attempt throttling with cool-down, and
 * per-connection heartbeat limits. In-memory here; swap for a shared store
 * (Redis) behind the same interfaces for multi-instance deployments.
 */

export interface RateDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
  readonly limit: number;
  readonly remaining: number;
}

export interface RateLimiter {
  take(key: string, now?: number): RateDecision;
}

/** Fixed-window counter: at most `limit` events per `windowMs` per key. */
export class FixedWindowRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  take(key: string, now: number = Date.now()): RateDecision {
    this.evict(now);
    const w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterSeconds: 0, limit: this.limit, remaining: this.limit - 1 };
    }
    if (w.count >= this.limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((w.resetAt - now) / 1000)),
        limit: this.limit,
        remaining: 0,
      };
    }
    w.count += 1;
    return { allowed: true, retryAfterSeconds: 0, limit: this.limit, remaining: this.limit - w.count };
  }

  private evict(now: number): void {
    for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
  }
}

/**
 * Failed-attempt throttle: after `threshold` failures within `windowMs`, the key
 * is blocked for `blockMs`. A success should `reset` the key.
 */
export class FailureThrottle {
  private readonly state = new Map<string, { count: number; resetAt: number; blockedUntil?: number }>();

  constructor(
    private readonly threshold: number,
    private readonly windowMs: number,
    private readonly blockMs: number,
  ) {}

  /** Seconds remaining in a block, or 0 if not blocked. */
  blockedFor(key: string, now: number = Date.now()): number {
    const f = this.state.get(key);
    if (f?.blockedUntil && f.blockedUntil > now) {
      return Math.max(1, Math.ceil((f.blockedUntil - now) / 1000));
    }
    return 0;
  }

  record(key: string, now: number = Date.now()): void {
    const f = this.state.get(key);
    if (!f || f.resetAt <= now) {
      this.state.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    f.count += 1;
    if (f.count >= this.threshold) {
      f.blockedUntil = now + this.blockMs;
    }
  }

  reset(key: string): void {
    this.state.delete(key);
  }
}

export interface ConnectorRateLimit {
  readonly pairing: RateLimiter;
  readonly pairingFailures: FailureThrottle;
  readonly heartbeat: RateLimiter;
}

/** Build limiters from env with safe production-ish defaults. */
export function defaultConnectorRateLimit(): ConnectorRateLimit {
  const pairingLimit = env.number("WP_PAIR_RATE_LIMIT", 20);
  const pairingWindowMs = env.number("WP_PAIR_RATE_WINDOW_MS", 10 * 60_000);
  const failThreshold = env.number("WP_PAIR_FAIL_THRESHOLD", 10);
  const failWindowMs = env.number("WP_PAIR_FAIL_WINDOW_MS", 15 * 60_000);
  const failBlockMs = env.number("WP_PAIR_FAIL_BLOCK_MS", 15 * 60_000);
  const hbLimit = env.number("WP_HEARTBEAT_RATE_LIMIT", 60);
  const hbWindowMs = env.number("WP_HEARTBEAT_RATE_WINDOW_MS", 60_000);

  return {
    pairing: new FixedWindowRateLimiter(pairingLimit, pairingWindowMs),
    pairingFailures: new FailureThrottle(failThreshold, failWindowMs, failBlockMs),
    heartbeat: new FixedWindowRateLimiter(hbLimit, hbWindowMs),
  };
}
