import type { Prisma } from '../../../generated/prisma/client.js';

/**
 * Shared projections.
 *
 * Only identity-safe fields are selected for a User. Password material lives on
 * `Account` and is never reachable from these queries, and `status` is included
 * because the UI must be able to render an inactive counterpart without
 * implying the account can receive new messages.
 */
export const chatUserSummarySelect = {
  publicId: true,
  name: true,
  role: true,
  status: true,
} satisfies Prisma.UserSelect;

export const chatTeamSummarySelect = {
  publicId: true,
  name: true,
} satisfies Prisma.TeamSelect;

export const chatChannelSelect = {
  id: true,
  conversationId: true,
  name: true,
  description: true,
  visibility: true,
  teamId: true,
  ownerId: true,
  createdAt: true,
  updatedAt: true,
  team: {
    select: chatTeamSummarySelect,
  },
  owner: {
    select: chatUserSummarySelect,
  },
} satisfies Prisma.ChatChannelSelect;

export const chatParticipantSelect = {
  userId: true,
  role: true,
  joinedAt: true,
  user: {
    select: chatUserSummarySelect,
  },
} satisfies Prisma.ChatParticipantSelect;

export const chatMessageSelect = {
  publicId: true,
  sequence: true,
  body: true,
  clientMessageId: true,
  createdAt: true,
  author: {
    select: chatUserSummarySelect,
  },
  reactions: {
    select: {
      emoji: true,
      userId: true,
    },
  },
} satisfies Prisma.ChatMessageSelect;

export const chatConversationDetailSelect = {
  id: true,
  publicId: true,
  type: true,
  sequenceCounter: true,
  lastMessageAt: true,
  createdAt: true,
  channel: {
    select: chatChannelSelect,
  },
  participants: {
    select: chatParticipantSelect,
    orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
  },
} satisfies Prisma.ChatConversationSelect;
