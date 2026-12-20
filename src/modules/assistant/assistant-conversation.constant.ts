/**
 * AI-OPS-B1 — Open Ops private AI conversation contracts.
 *
 * These bounds are deliberately finite so a conversation can never grow the
 * prompt without limit. They are independent of the message persistence cap:
 * the full conversation remains available through paginated history, while a
 * single turn only receives a bounded recent window as context.
 */
export const ASSISTANT_ERROR_CODE = {
  CONVERSATION_NOT_FOUND: 'ASSISTANT_CONVERSATION_NOT_FOUND',
} as const;

export const ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH = 80;
export const ASSISTANT_CONVERSATION_DEFAULT_TITLE = 'New conversation';

export const ASSISTANT_MESSAGE_MIN_LENGTH = 3;
export const ASSISTANT_MESSAGE_MAX_LENGTH = 1000;

export const ASSISTANT_HISTORY_MAX_MESSAGES = 12;
export const ASSISTANT_HISTORY_MAX_CHARACTERS = 6_000;

/**
 * Per-user message budget enforced by the existing per-user throttler guard.
 * The route is marked `@UserThrottled()` so the address-keyed global guard
 * skips it and one heavy user behind NAT cannot throttle the whole network.
 */
export const OPEN_OPS_MESSAGE_RATE_LIMIT = 10;
export const OPEN_OPS_MESSAGE_RATE_TTL_MS = 60_000;
