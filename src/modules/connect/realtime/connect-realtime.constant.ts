/**
 * CONNECT-B3 — real-time transport constants.
 *
 * Event names are part of the public client contract, so they are declared once
 * here and never inline in a gateway handler.
 */

export const CONNECT_WS_NAMESPACE = '/connect';

export const CONNECT_CLIENT_EVENT = {
  SUBSCRIBE: 'connect:subscribe',
  UNSUBSCRIBE: 'connect:unsubscribe',
  MESSAGE_SEND: 'message:send',
  MESSAGE_READ: 'message:read',
  TYPING_START: 'typing:start',
  TYPING_STOP: 'typing:stop',
  PRESENCE_HEARTBEAT: 'presence:heartbeat',
  PRESENCE_ACTIVITY: 'presence:activity',
} as const;

export const CONNECT_SERVER_EVENT = {
  READY: 'connect:ready',
  MESSAGE_CREATED: 'message:created',
  READ_UPDATED: 'read:updated',
  REACTION_CHANGED: 'reaction:changed',
  TYPING_CHANGED: 'typing:changed',
  PRESENCE_CHANGED: 'presence:changed',
  CONVERSATION_UPDATED: 'conversation:updated',
  NOTIFICATION_CREATED: 'notification:created',
} as const;

/** Socket.IO room names. Clients can never submit a room name directly. */
export function conversationRoom(conversationPublicId: string): string {
  return `conversation:${conversationPublicId}`;
}

export function userRoom(userId: string): string {
  return `user:${userId}`;
}

/**
 * Privacy-safe handshake rejection reasons. They are intentionally generic: a
 * rejected client learns that authentication failed, never why.
 */
export const CONNECT_HANDSHAKE_ERROR = {
  ORIGIN_NOT_ALLOWED: 'ORIGIN_NOT_ALLOWED',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  ACCOUNT_NOT_ACTIVE: 'ACCOUNT_NOT_ACTIVE',
  CONNECTION_LIMIT: 'CONNECTION_LIMIT',
  TRANSPORT_DISABLED: 'TRANSPORT_DISABLED',
} as const;

/**
 * Fixed-window budgets. They are in-memory and per instance on purpose: a
 * persistent per-user counter would require a new database enum/table that is
 * outside the authorized CONNECT-B3 schema scope.
 */
export const CONNECT_RATE_WINDOW_MS = 60_000;

export const CONNECT_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
