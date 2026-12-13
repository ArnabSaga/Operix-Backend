import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception.js';
import { CONNECT_ERROR_CODE } from './connect.constant.js';
import {
  CONNECT_SUMMARY_COOLDOWN_MAX_ENTRIES,
  CONNECT_SUMMARY_COOLDOWN_MS,
} from './connect-summary.constant.js';

/**
 * Per-user, per-conversation summary cooldown.
 *
 * This is an in-process abuse control, consistent with the single-instance
 * CONNECT-B3 real-time limits. It is deliberately not described as a
 * distributed or production-global quota: a multi-instance deployment would
 * need shared state, which is not approved. The HTTP throttler still provides
 * the per-user hourly budget.
 *
 * The cooldown is keyed by `viewer + conversation` so one participant can never
 * block another participant's requests for the same conversation.
 */
@Injectable()
export class ConnectSummaryCooldown {
  private readonly requests = new Map<string, number>();
  private readonly cooldownMs = CONNECT_SUMMARY_COOLDOWN_MS;

  /**
   * Records the attempt and throws when the previous attempt is still cooling
   * down. It is called only after authorization and after a non-empty message
   * selection, so an empty range never consumes the budget.
   */
  assertAllowed(
    viewerId: string,
    conversationPublicId: string,
    now: number = Date.now(),
  ): void {
    const key = `${viewerId}:${conversationPublicId}`;
    const previous = this.requests.get(key);

    if (previous !== undefined) {
      const elapsed = now - previous;

      if (elapsed >= 0 && elapsed < this.cooldownMs) {
        const retryAfter = Math.max(
          1,
          Math.ceil((this.cooldownMs - elapsed) / 1_000),
        );

        throw new AppException(
          HttpStatus.TOO_MANY_REQUESTS,
          CONNECT_ERROR_CODE.SUMMARY_COOLDOWN,
          'Please wait before summarizing this conversation again.',
          { retryAfter },
        );
      }
    }

    this.requests.set(key, now);
    this.prune(now);
  }

  /** Test and maintenance hook; the map holds no durable state. */
  reset(): void {
    this.requests.clear();
  }

  private prune(now: number): void {
    if (this.requests.size <= CONNECT_SUMMARY_COOLDOWN_MAX_ENTRIES) {
      return;
    }

    for (const [key, requestedAt] of this.requests) {
      if (now - requestedAt >= this.cooldownMs) {
        this.requests.delete(key);
      }
    }

    // Expired entries are normally enough. If they are not, the oldest keys are
    // dropped so the map has a hard memory bound; losing a cooldown entry only
    // relaxes a best-effort abuse control and never grants access.
    const overflow = this.requests.size - CONNECT_SUMMARY_COOLDOWN_MAX_ENTRIES;

    if (overflow <= 0) {
      return;
    }

    let removed = 0;

    for (const key of this.requests.keys()) {
      this.requests.delete(key);
      removed += 1;

      if (removed >= overflow) {
        break;
      }
    }
  }
}
