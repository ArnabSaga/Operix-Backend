import { Injectable } from '@nestjs/common';

interface Bucket {
  windowStart: number;
  count: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Whole seconds until the current window resets. */
  retryAfter: number;
}

/**
 * In-memory fixed-window limiter for socket events.
 *
 * A database-backed counter would need a new enum/table, which is outside the
 * authorized CONNECT-B3 schema scope, so the budget is per process. That is a
 * documented single-instance limitation, not a claim of distributed safety.
 */
@Injectable()
export class ConnectRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  consume(
    key: string,
    limit: number,
    windowMs: number,
    now: number = Date.now(),
  ): RateLimitDecision {
    const bucket = this.buckets.get(key);

    if (!bucket || now - bucket.windowStart >= windowMs) {
      this.buckets.set(key, { windowStart: now, count: 1 });
      return { allowed: true, retryAfter: 0 };
    }

    if (bucket.count >= limit) {
      return {
        allowed: false,
        retryAfter: Math.max(
          1,
          Math.ceil((windowMs - (now - bucket.windowStart)) / 1000),
        ),
      };
    }

    bucket.count += 1;
    return { allowed: true, retryAfter: 0 };
  }

  /** Drops windows that can no longer apply. Keeps the map bounded. */
  prune(windowMs: number, now: number = Date.now()): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.windowStart >= windowMs) {
        this.buckets.delete(key);
      }
    }
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
