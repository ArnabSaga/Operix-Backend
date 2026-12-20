import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import { APP_ERROR_CODE } from '../errors/app-error-code.constant.js';
import { AppException } from '../errors/app.exception.js';
import { OPERIX_USER_THROTTLED_METADATA_KEY } from './user-throttled.decorator.js';

@Injectable()
export class OperixThrottlerGuard extends ThrottlerGuard {
  /**
   * The address-keyed global guard must not enforce a route budget that is
   * explicitly scoped to one authenticated user. Otherwise a 1-hour per-user
   * AI limit would also become a 1-hour per-IP limit and lock out every user
   * behind the same NAT.
   */
  protected override shouldSkip(context: ExecutionContext): Promise<boolean> {
    return Promise.resolve(
      this.reflector.getAllAndOverride<boolean>(
        OPERIX_USER_THROTTLED_METADATA_KEY,
        [context.getHandler(), context.getClass()],
      ) === true,
    );
  }

  protected override throwThrottlingException(
    _context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const retryAfter = Math.max(1, Math.ceil(detail.timeToBlockExpire));
    return Promise.reject(
      new AppException(429, APP_ERROR_CODE.RATE_LIMITED, 'Too many requests.', {
        retryAfter,
      }),
    );
  }
}
