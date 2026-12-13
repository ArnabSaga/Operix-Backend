/**
 * CONNECT-B2 — Operix Connect REST foundation constants.
 *
 * Error codes are Connect-specific so a client can distinguish a messaging
 * policy rejection from a generic 403/404. They are returned inside the shared
 * `{ message, code, details }` envelope.
 */
export const CONNECT_ERROR_CODE = {
  RECIPIENT_NOT_FOUND: 'CONNECT_RECIPIENT_NOT_FOUND',
  RECIPIENT_NOT_ACTIVE: 'CONNECT_RECIPIENT_NOT_ACTIVE',
  RECIPIENT_NOT_ELIGIBLE: 'CONNECT_RECIPIENT_NOT_ELIGIBLE',
  SELF_CONVERSATION_NOT_ALLOWED: 'CONNECT_SELF_CONVERSATION_NOT_ALLOWED',
  CONVERSATION_NOT_FOUND: 'CONNECT_CONVERSATION_NOT_FOUND',
  MESSAGE_NOT_FOUND: 'CONNECT_MESSAGE_NOT_FOUND',
  MESSAGE_ID_REUSED: 'CONNECT_MESSAGE_ID_REUSED',
  CONVERSATION_READ_ONLY: 'CONNECT_CONVERSATION_READ_ONLY',
  READ_SEQUENCE_INVALID: 'CONNECT_READ_SEQUENCE_INVALID',
  REACTION_INVALID: 'CONNECT_REACTION_INVALID',
  CHANNEL_NOT_FOUND: 'CONNECT_CHANNEL_NOT_FOUND',
  CHANNEL_NOT_JOINABLE: 'CONNECT_CHANNEL_NOT_JOINABLE',
  CHANNEL_CREATION_FORBIDDEN: 'CONNECT_CHANNEL_CREATION_FORBIDDEN',
  CHANNEL_ADMIN_REQUIRED: 'CONNECT_CHANNEL_ADMIN_REQUIRED',
  CHANNEL_OWNER_ONLY: 'CONNECT_CHANNEL_OWNER_ONLY',
  CHANNEL_OWNER_MUST_TRANSFER: 'CONNECT_CHANNEL_OWNER_MUST_TRANSFER',
  CHANNEL_PARTICIPANT_NOT_FOUND: 'CONNECT_CHANNEL_PARTICIPANT_NOT_FOUND',
  CHANNEL_TARGET_NOT_ELIGIBLE: 'CONNECT_CHANNEL_TARGET_NOT_ELIGIBLE',
  CHANNEL_SELF_ACTION_NOT_ALLOWED: 'CONNECT_CHANNEL_SELF_ACTION_NOT_ALLOWED',
  SEARCH_RANGE_INVALID: 'CONNECT_SEARCH_RANGE_INVALID',
  REALTIME_NOT_SUBSCRIBED: 'CONNECT_REALTIME_NOT_SUBSCRIBED',
  REALTIME_UNAUTHORIZED: 'CONNECT_REALTIME_UNAUTHORIZED',
  REALTIME_SUBSCRIPTION_LIMIT: 'CONNECT_REALTIME_SUBSCRIPTION_LIMIT',
  REALTIME_CONNECTION_LIMIT: 'CONNECT_REALTIME_CONNECTION_LIMIT',
} as const;

/**
 * CONNECT-N1 — Direct Message notification policy.
 *
 * Only one-to-one Direct Messages notify, and only the receiving participant.
 * Channel messages, mentions, email, push and digests are deliberately absent.
 * The target discriminator is the one `resolvePublicReference` already supports
 * for `CHAT_CONVERSATION`, so a notification never exposes the internal cuid.
 */
export const CONNECT_NOTIFICATION = {
  DIRECT_MESSAGE_RECEIVED: 'DIRECT_MESSAGE_RECEIVED',
} as const;

export const CONNECT_NOTIFICATION_TARGET = {
  CHAT_CONVERSATION: 'CHAT_CONVERSATION',
} as const;

export const CONNECT_MESSAGE_MAX_LENGTH = 4000;
export const CONNECT_CLIENT_MESSAGE_ID_MAX_LENGTH = 100;
export const CONNECT_REACTION_MAX_LENGTH = 64;
export const CONNECT_CHANNEL_NAME_MAX_LENGTH = 80;
export const CONNECT_CHANNEL_DESCRIPTION_MAX_LENGTH = 500;

export const CONNECT_MESSAGE_DEFAULT_PAGE_SIZE = 50;
export const CONNECT_MESSAGE_MAX_PAGE_SIZE = 100;
export const CONNECT_CONVERSATION_DEFAULT_PAGE_SIZE = 30;
export const CONNECT_CHANNEL_DEFAULT_PAGE_SIZE = 30;
export const CONNECT_RECIPIENT_DEFAULT_LIMIT = 20;
export const CONNECT_RECIPIENT_MAX_LIMIT = 50;

/**
 * CONNECT-B4 search bounds.
 *
 * An unbounded full-text query would let one caller force a large
 * `websearch_to_tsquery` parse and a wide GIN scan, so both the query text and
 * the page size are capped. The excerpt length bounds the plain-text snippet
 * returned per hit.
 */
export const CONNECT_SEARCH_QUERY_MAX_LENGTH = 200;
export const CONNECT_SEARCH_DEFAULT_PAGE_SIZE = 20;
export const CONNECT_SEARCH_MAX_PAGE_SIZE = 50;
export const CONNECT_SEARCH_EXCERPT_LENGTH = 240;

/** Characters of a message body included in a conversation-list preview. */
export const CONNECT_MESSAGE_PREVIEW_LENGTH = 200;

/**
 * Prisma unique-constraint violation. Used only as a retry signal by callers
 * that then re-read the winning row; it must never be surfaced as a 500.
 */
export const PRISMA_UNIQUE_VIOLATION_CODE = 'P2002';
