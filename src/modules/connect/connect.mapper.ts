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
  ChatTeamSummary,
  ChatUserRow,
  ChatUserSummary,
} from './connect.interface.js';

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
