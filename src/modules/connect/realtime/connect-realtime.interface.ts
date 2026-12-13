import type {
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums.js';
import type {
  ChatMessageResponse,
  ChatReactionSummary,
} from '../connect.interface.js';

export type ConnectPresenceStatus = 'ONLINE' | 'AWAY' | 'OFFLINE';

/** Emitted immediately after a successful handshake. */
export interface ConnectReadyEvent {
  user: {
    id: string;
    role: UserRole;
    status: UserStatus;
  };
  presence: ConnectPresenceStatus;
  heartbeatIntervalMs: number;
  typingTimeoutMs: number;
}

export interface MessageCreatedEvent {
  conversationId: string;
  message: ChatMessageResponse;
}

export interface ReadUpdatedEvent {
  conversationId: string;
  userId: string;
  lastReadSequence: string;
  lastReadAt: string;
}

export type ReactionChangeAction = 'ADDED' | 'REMOVED';

/**
 * Viewer-neutral reaction payload. It never contains `reactedByViewer` because
 * the same event is delivered to every participant, and it never contains an
 * internal id.
 */
export interface ReactionChangedEvent {
  conversationId: string;
  messageId: string;
  actorId: string;
  emoji: string;
  action: ReactionChangeAction;
  reactions: Pick<ChatReactionSummary, 'emoji' | 'count'>[];
}

export interface TypingChangedEvent {
  conversationId: string;
  userId: string;
  typing: boolean;
}

export interface PresenceChangedEvent {
  userId: string;
  status: ConnectPresenceStatus;
}

/**
 * Access or descriptive state of a conversation changed. `available: false`
 * means the socket has been evicted and must stop rendering the conversation
 * until REST confirms access again.
 */
export interface ConversationUpdatedEvent {
  conversationId: string;
  available: boolean;
  title?: string;
}

export interface ConnectAckError {
  code: string;
  message: string;
}

export type ConnectAck<T> =
  ({ ok: true } & T) | { ok: false; error: ConnectAckError };

export interface SubscribeAck {
  conversationId: string;
  sequenceCounter: string;
}

export interface UnsubscribeAck {
  conversationId: string;
}

export interface SendMessageAck {
  conversation: { id: string };
  message: ChatMessageResponse;
  created: boolean;
}

export interface MarkReadAck {
  conversationId: string;
  lastReadSequence: string;
  lastReadAt: string;
  unreadCount: number;
}

export interface TypingAck {
  conversationId: string;
  typing: boolean;
}

export interface PresenceAck {
  status: ConnectPresenceStatus;
  serverTime: string;
}
