import type {
  ChatChannelVisibility,
  ChatConversationType,
  ChatParticipantRole,
} from '../../../generated/prisma/enums.js';
import { CONNECT_MESSAGE_PREVIEW_LENGTH } from './connect.constant.js';
import type {
  ChatChannelResponse,
  ChatMessagePreviewResponse,
  ChatMessageResponse,
  ChatParticipantResponse,
  ChatReactionRow,
  ChatReactionSummary,
  ChatSearchResultResponse,
  ChatTeamSummary,
  ChatUserRow,
  ChatUserSummary,
} from './connect.interface.js';
import type { SearchSqlRow } from './connect-search.query.js';
import { buildSearchExcerpt } from './connect-search.query.js';

export function mapChatUser(row: ChatUserRow): ChatUserSummary {
  return {
    id: row.publicId,
    name: row.name,
    role: row.role,
    status: row.status,
  };
}

export function mapChatTeam(row: {
  publicId: string;
  name: string;
}): ChatTeamSummary {
  return { id: row.publicId, name: row.name };
}

export function aggregateReactions(
  rows: readonly ChatReactionRow[],
  viewerId: string,
): ChatReactionSummary[] {
  const grouped = new Map<
    string,
    { count: number; reactedByViewer: boolean }
  >();

  for (const row of rows) {
    const entry = grouped.get(row.emoji) ?? {
      count: 0,
      reactedByViewer: false,
    };
    entry.count += 1;
    if (row.userId === viewerId) {
      entry.reactedByViewer = true;
    }
    grouped.set(row.emoji, entry);
  }

  return [...grouped.entries()]
    .map(([emoji, entry]) => ({
      emoji,
      count: entry.count,
      reactedByViewer: entry.reactedByViewer,
    }))
    .sort(
      (left, right) =>
        right.count - left.count || left.emoji.localeCompare(right.emoji),
    );
}

export function mapParticipant(row: {
  role: ChatParticipantRole;
  joinedAt: Date;
  user: ChatUserRow;
}): ChatParticipantResponse {
  return {
    user: mapChatUser(row.user),
    role: row.role,
    joinedAt: row.joinedAt.toISOString(),
  };
}

export function mapChannel(
  row: {
    name: string;
    description: string | null;
    visibility: ChatChannelVisibility;
    team: { publicId: string; name: string } | null;
    owner: ChatUserRow;
  },
  viewerRole: ChatParticipantRole | null,
): ChatChannelResponse {
  return {
    name: row.name,
    description: row.description,
    visibility: row.visibility,
    team: row.team ? mapChatTeam(row.team) : null,
    owner: mapChatUser(row.owner),
    viewerRole,
  };
}

export function mapMessage(
  row: {
    publicId: string;
    sequence: bigint;
    body: string;
    clientMessageId: string | null;
    createdAt: Date;
    author: ChatUserRow;
    reactions: ChatReactionRow[];
  },
  viewerId: string,
  conversationPublicId: string,
): ChatMessageResponse {
  return {
    id: row.publicId,
    conversationId: conversationPublicId,
    sequence: row.sequence.toString(),
    body: row.body,
    author: mapChatUser(row.author),
    clientMessageId: row.clientMessageId,
    createdAt: row.createdAt.toISOString(),
    reactions: aggregateReactions(row.reactions, viewerId),
  };
}

export function mapMessagePreview(row: {
  publicId: string;
  sequence: bigint;
  body: string;
  createdAt: Date;
  author: ChatUserRow;
}): ChatMessagePreviewResponse {
  const preview =
    row.body.length > CONNECT_MESSAGE_PREVIEW_LENGTH
      ? `${row.body.slice(0, CONNECT_MESSAGE_PREVIEW_LENGTH)}…`
      : row.body;

  return {
    id: row.publicId,
    sequence: row.sequence.toString(),
    preview,
    author: mapChatUser(row.author),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * A conversation title is derived, never stored: the channel name for a channel
 * and the counterpart name for a direct conversation. `participants` must
 * contain the viewer so the counterpart can be resolved without a second query.
 */
export function resolveConversationTitle(
  type: ChatConversationType,
  channelName: string | null,
  participants: readonly { userId: string; user: ChatUserRow }[],
  viewerId: string,
): string {
  if (type === 'CHANNEL') {
    return channelName ?? 'Channel';
  }

  const counterpart = participants.find(
    (participant) => participant.userId !== viewerId,
  );

  return counterpart?.user.name ?? 'Direct message';
}

/**
 * Maps one authorized search row to the public contract.
 *
 * The SQL already resolved the direct counterpart from the viewer's side, so a
 * DM result never reveals the conversation's other internal id. `relevance` is
 * rounded to six decimals because raw `ts_rank` output is noisy and not meant
 * to be compared with exact equality by a client.
 */
export function mapSearchResult(
  row: SearchSqlRow,
  text: string | null,
): ChatSearchResultResponse {
  const counterpart =
    row.counterpartPublicId !== null &&
    row.counterpartName !== null &&
    row.counterpartRole !== null &&
    row.counterpartStatus !== null
      ? {
          id: row.counterpartPublicId,
          name: row.counterpartName,
          role: row.counterpartRole,
          status: row.counterpartStatus,
        }
      : null;

  const title =
    row.conversationType === 'CHANNEL'
      ? (row.channelName ?? 'Channel')
      : (counterpart?.name ?? 'Direct message');

  const channel =
    row.conversationType === 'CHANNEL' &&
    row.channelName !== null &&
    row.channelVisibility !== null
      ? {
          name: row.channelName,
          visibility: row.channelVisibility,
          team:
            row.channelTeamPublicId !== null && row.channelTeamName !== null
              ? {
                  id: row.channelTeamPublicId,
                  name: row.channelTeamName,
                }
              : null,
        }
      : null;

  return {
    messageId: row.messagePublicId,
    conversation: {
      id: row.conversationPublicId,
      type: row.conversationType,
      title,
      channel,
      counterpart: row.conversationType === 'DIRECT' ? counterpart : null,
    },
    author: {
      id: row.authorPublicId,
      name: row.authorName,
      role: row.authorRole,
      status: row.authorStatus,
    },
    excerpt: buildSearchExcerpt(row.body, text),
    sequence: row.sequence.toString(),
    createdAt: row.createdAt.toISOString(),
    relevance:
      text === null || row.relevance === null
        ? null
        : Math.round(row.relevance * 1_000_000) / 1_000_000,
  };
}
