import { SetMetadata } from '@nestjs/common';

/**
 * Marks a route whose request budget is owned by `OperixUserThrottlerGuard`.
 *
 * Without this marker, a route-level `@Throttle` is also read by the globally
 * registered address-keyed guard. A long window would then block every user
 * behind one NAT, not just the caller. The global guard skips marked routes;
 * the per-user guard explicitly does not skip them.
 */
export const OPERIX_USER_THROTTLED_METADATA_KEY = 'operix:user-throttled';

export const UserThrottled = (): MethodDecorator =>
  SetMetadata(OPERIX_USER_THROTTLED_METADATA_KEY, true);
