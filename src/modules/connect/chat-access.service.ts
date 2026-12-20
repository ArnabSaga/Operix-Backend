import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  ChatChannelVisibility,
  ChatConversationType,
  ChatParticipantRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { PrismaTransactionClient } from '../../shared/database/transaction-client.type.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { CONNECT_ERROR_CODE } from './connect.constant.js';
import { chatChannelSelect, chatUserSummarySelect } from './connect.select.js';
import { isChannelAdmin, type ChannelPolicyViewer } from './connect-policy.js';

export type ConnectDb = PrismaService | PrismaTransactionClient;

const conversationAccessSelect = {
  id: true,
  publicId: true,
  type: true,
  directUserOneId: true,
  directUserTwoId: true,
  sequenceCounter: true,
  lastMessageAt: true,
  createdAt: true,
  directUserOne: {
    select: {
      id: true,
      status: true,
    },
  },
  directUserTwo: {
    select: {
      id: true,
      status: true,
    },
  },
  channel: {
    select: chatChannelSelect,
  },
} satisfies Prisma.ChatConversationSelect;

type ConversationAccessRow = Prisma.ChatConversationGetPayload<{
  select: typeof conversationAccessSelect;
}>;

export type ReadableConversation = ConversationAccessRow & {
  participantRole: ChatParticipantRole;
};

/**
 * The single authorization gate for every Connect read and write.
 *
 * A conversation is readable only when the caller has a participant row AND,
 * for a TEAM channel, still satisfies live Team membership. The live check is
 * what revokes access immediately after a Team transfer, even though the
 * materialized participant row survives until CONNECT-B3 synchronizes it.
 *
 * Every failure is reported as `404 CONNECT_CONVERSATION_NOT_FOUND` so an
 * unauthorized caller cannot probe for the existence of a private conversation.
 */
@Injectable()
export class ChatAccessService {
  async loadReadableConversation(
    db: ConnectDb,
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<ReadableConversation> {
    const conversation = await db.chatConversation.findUnique({
      where: { publicId: conversationPublicId },
      select: conversationAccessSelect,
    });

    if (!conversation) {
      throw conversationNotFound();
    }

    const participant = await db.chatParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: viewer.userId,
        },
      },
      select: { role: true },
    });

    if (!participant) {
      throw conversationNotFound();
    }

    if (
      conversation.channel?.visibility === ChatChannelVisibility.TEAM &&
      !(await this.isTeamEligible(
        db,
        conversation.channel.teamId,
        viewer.userId,
      ))
    ) {
      throw conversationNotFound();
    }

    return {
      ...conversation,
      participantRole: participant.role,
    };
  }

  /** Live Team membership or Team administration authority, nothing else. */
  async isTeamEligible(
    db: ConnectDb,
    teamId: string | null,
    userId: string,
  ): Promise<boolean> {
    if (!teamId) {
      return false;
    }

    const team = await db.team.findFirst({
      where: {
        id: teamId,
        OR: [{ adminId: userId }, { members: { some: { memberId: userId } } }],
      },
      select: { id: true },
    });

    return team !== null;
  }

  /** Live eligibility for a User other than the caller (invites, transfers). */
  async isUserEligibleForTeamChannel(
    db: ConnectDb,
    teamId: string | null,
    userId: string,
  ): Promise<boolean> {
    return this.isTeamEligible(db, teamId, userId);
  }

  assertChannelAdmin(
    viewerId: string,
    channel: {
      visibility: ChatChannelVisibility;
      teamId: string | null;
      ownerId: string;
    },
    participantRole: ChatParticipantRole,
  ): void {
    if (!isChannelAdmin(viewerId, channel, participantRole)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.CHANNEL_ADMIN_REQUIRED,
        'Only the channel owner or a channel administrator may perform this action.',
      );
    }
  }

  /**
   * A direct conversation is read-only while the other endpoint is not ACTIVE:
   * an inactive account may not receive new messages.
   */
  assertConversationAcceptsMessages(
    conversation: ReadableConversation,
    viewerId: string,
  ): void {
    if (conversation.type !== ChatConversationType.DIRECT) {
      return;
    }

    const counterpart =
      conversation.directUserOneId === viewerId
        ? conversation.directUserTwo
        : conversation.directUserOne;

    if (counterpart?.status !== UserStatus.ACTIVE) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CONVERSATION_READ_ONLY,
        'This conversation cannot receive new messages because the other participant is not active.',
      );
    }
  }

  async loadViewerPolicyContext(
    db: ConnectDb,
    viewer: OperixViewer,
  ): Promise<ChannelPolicyViewer & { teamAdminId: string | null }> {
    const user = await db.user.findUnique({
      where: { id: viewer.userId },
      select: {
        id: true,
        role: true,
        teamMembership: {
          select: {
            teamId: true,
            team: { select: { adminId: true } },
          },
        },
        administeredTeams: { select: { id: true } },
      },
    });

    if (!user) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        APP_ERROR_CODE.AUTH_REQUIRED,
        'Authentication required.',
      );
    }

    return {
      userId: user.id,
      role: user.role,
      teamId: user.teamMembership?.teamId ?? null,
      teamAdminId: user.teamMembership?.team.adminId ?? null,
      administeredTeamIds: user.administeredTeams.map((team) => team.id),
    };
  }

  async loadUserSummary(db: ConnectDb, userId: string) {
    return db.user.findUnique({
      where: { id: userId },
      select: chatUserSummarySelect,
    });
  }
}

export function conversationNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
    'Conversation not found.',
  );
}

export function channelNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    CONNECT_ERROR_CODE.CHANNEL_NOT_FOUND,
    'Channel not found.',
  );
}
