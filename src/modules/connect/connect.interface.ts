import type {
  ChatChannelVisibility,
  ChatConversationType,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type { ConnectSummaryRange } from './connect-summary.constant.js';

/**
 * Public Connect contracts.
 *
 * Every identifier in a response is a public UUID. Internal cuids never leave
 * the service layer. Every 64-bit sequence is serialized as a decimal string
 * because `JSON.stringify` throws on `BigInt`.
 */

export interface ChatUserSummary {
  id: string;
  name: string;
  role: UserRole;
  status: UserStatus;
}

export interface ChatUserRow {
  publicId: string;
  name: string;
  role: UserRole;
  status: UserStatus;
}

export interface ChatReactionRow {
  emoji: string;
  userId: string;
}

export interface ChatReactionSummary {
  emoji: string;
  count: number;
  reactedByViewer: boolean;
}

export interface ChatParticipantResponse {
  user: ChatUserSummary;
  role: ChatParticipantRole;
  joinedAt: string;
}

export interface ChatTeamSummary {
  id: string;
  name: string;
}

export interface ChatChannelResponse {
  name: string;
  description: string | null;
  visibility: ChatChannelVisibility;
  team: ChatTeamSummary | null;
  owner: ChatUserSummary;
  viewerRole: ChatParticipantRole | null;
}

export interface ChatMessageResponse {
  id: string;
  conversationId: string;
  sequence: string;
  body: string;
  author: ChatUserSummary;
  clientMessageId: string | null;
  createdAt: string;
  reactions: ChatReactionSummary[];
}

export interface ChatMessagePreviewResponse {
  id: string;
  sequence: string;
  preview: string;
  author: ChatUserSummary;
  createdAt: string;
}

export interface ChatConversationResponse {
  id: string;
  type: ChatConversationType;
  title: string;
  participants: ChatParticipantResponse[];
  channel: ChatChannelResponse | null;
  lastMessage: ChatMessagePreviewResponse | null;
  lastMessageAt: string | null;
  sequenceCounter: string;
  lastReadSequence: string;
  unreadCount: number;
  createdAt: string;
}

export interface PaginatedChatConversationResponse {
  data: ChatConversationResponse[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface ChatMessagePageResponse {
  data: ChatMessageResponse[];
  meta: {
    limit: number;
    hasMore: boolean;
    nextOlderCursor: string | null;
    nextNewerCursor: string | null;
  };
}

export interface CreateDirectConversationResponse {
  conversation: ChatConversationResponse;
  created: boolean;
}

export interface SendMessageResponse {
  message: ChatMessageResponse;
  created: boolean;
}

export interface MarkReadResponse {
  lastReadSequence: string;
  lastReadAt: string;
  unreadCount: number;
}

export interface ReactionMutationResponse {
  messageId: string;
  reactions: ChatReactionSummary[];
}

export interface ChatRecipientResponse {
  id: string;
  name: string;
  role: UserRole;
  team: ChatTeamSummary | null;
  dmEligible: boolean;
}

/**
 * CONNECT-B4 — message search contract.
 *
 * A search hit never exposes a conversation the viewer cannot already read, an
 * internal cuid, or a database-generated HTML fragment. `relevance` is `null`
 * when the request had no text query, because a filter-only browse has no rank
 * and a fabricated `0` would be a lie.
 */
export type ChatSearchSort = 'relevance' | 'newest' | 'oldest';

export interface ChatSearchChannelSummary {
  name: string;
  visibility: ChatChannelVisibility;
  team: ChatTeamSummary | null;
}

export interface ChatSearchConversationSummary {
  id: string;
  type: ChatConversationType;
  title: string;
  channel: ChatSearchChannelSummary | null;
  counterpart: ChatUserSummary | null;
}

export interface ChatSearchResultResponse {
  messageId: string;
  conversation: ChatSearchConversationSummary;
  author: ChatUserSummary;
  excerpt: string;
  sequence: string;
  createdAt: string;
  relevance: number | null;
}

export interface ChatSearchResponse {
  data: ChatSearchResultResponse[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    sort: ChatSearchSort;
    query: string | null;
  };
}

export interface ChatRecipientListResponse {
  data: ChatRecipientResponse[];
  meta: {
    limit: number;
    hasMore: boolean;
  };
}

export interface ChatChannelListItemResponse {
  id: string;
  name: string;
  description: string | null;
  visibility: ChatChannelVisibility;
  team: ChatTeamSummary | null;
  owner: ChatUserSummary;
  joined: boolean;
  canJoin: boolean;
  participantCount: number;
  viewerRole: ChatParticipantRole | null;
  lastMessageAt: string | null;
  createdAt: string;
}

export interface PaginatedChatChannelResponse {
  data: ChatChannelListItemResponse[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface ChatChannelDetailResponse {
  id: string;
  name: string;
  description: string | null;
  visibility: ChatChannelVisibility;
  team: ChatTeamSummary | null;
  owner: ChatUserSummary;
  /**
   * `null` only when the caller created a TEAM channel as a Super Admin without
   * becoming a participant; such a creator has no channel role and no message
   * access. Every authorized channel reader receives their real role.
   */
  viewerRole: ChatParticipantRole | null;
  participants: ChatParticipantResponse[];
  lastMessageAt: string | null;
  sequenceCounter: string;
  lastReadSequence: string;
  unreadCount: number;
  createdAt: string;
}

export interface ChatPresenceResponse {
  visibility: 'EVERYONE' | 'NOBODY';
  lastSeenAt: string | null;
}

/**
 * CONNECT-AI1 — advisory conversation summary contract.
 *
 * `conversationId` and every other identifier are public UUIDs. Sequence values
 * stay decimal strings. `summary` is `null` only for the empty-range result,
 * where the model was deliberately not called. Nothing in this response is
 * persisted.
 */
export interface ChatSummaryActionItem {
  action: string;
  ownerMentioned: string | null;
  dueDateMentioned: string | null;
  sourceSequences: string[];
}

export interface ChatSummaryResponse {
  conversationId: string;
  range: ConnectSummaryRange;
  isEmpty: boolean;
  window: {
    from: string | null;
    to: string | null;
  };
  messages: {
    count: number;
    truncated: boolean;
    firstSequence: string | null;
    lastSequence: string | null;
    firstMessageAt: string | null;
    lastMessageAt: string | null;
    limits: {
      maxMessages: number;
      maxCharacters: number;
    };
  };
  summary: string | null;
  highlights: string[];
  actionItems: ChatSummaryActionItem[];
  limitations: string[];
  meta: {
    provider: string | null;
    model: string | null;
    attempts: number;
    latencyMs: number;
  };
}
