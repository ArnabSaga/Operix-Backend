import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  ChatChannelVisibility,
  ChatConversationType,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import {
  createPaginationMeta,
  normalizePagination,
} from '../../shared/pagination/pagination.helper.js';
import {
  ChatAccessService,
  channelNotFound,
  type ConnectDb,
} from './chat-access.service.js';
import { countUnreadForConversation } from './chat-unread.helper.js';
import {
  CONNECT_ERROR_CODE,
  PRISMA_UNIQUE_VIOLATION_CODE,
} from './connect.constant.js';
import type {
  ChatChannelDetailResponse,
  ChatChannelListItemResponse,
  PaginatedChatChannelResponse,
} from './connect.interface.js';
import { mapChatUser, mapParticipant } from './connect.mapper.js';
import {
  canCreateChannel,
  canJoinChannel,
  resolveTeamChannelOwner,
  type ChannelPolicyViewer,
} from './connect-policy.js';
import { chatChannelSelect, chatParticipantSelect } from './connect.select.js';
import type { AddChannelParticipantDto } from './dto/add-channel-participant.dto.js';
import type { CreateChannelDto } from './dto/create-channel.dto.js';
import type { ListChannelQueryDto } from './dto/list-channel-query.dto.js';
import type { TransferChannelOwnershipDto } from './dto/transfer-channel-ownership.dto.js';
import type { UpdateChannelDto } from './dto/update-channel.dto.js';
import { ConnectEventPublisher } from './realtime/connect-event.publisher.js';
import { ConnectSubscriptionService } from './realtime/connect-subscription.service.js';

const channelWithConversationSelect = {
  ...chatChannelSelect,
  conversation: {
    select: {
      publicId: true,
      sequenceCounter: true,
      lastMessageAt: true,
      createdAt: true,
    },
  },
} satisfies Prisma.ChatChannelSelect;

type ChannelRow = Prisma.ChatChannelGetPayload<{
  select: typeof channelWithConversationSelect;
}>;

/**
 * Channel lifecycle for the three approved visibility modes.
 *
 * Creation writes the conversation, the channel row, the owner participant and
 * the owner read position in one transaction. TEAM channels always re-check
 * live Team membership instead of trusting the materialized participant rows.
 *
 * Changing visibility or Team scope is not supported in V1 because either
 * change would silently invalidate existing membership; archiving has no
 * column in the CONNECT-B1 schema and is therefore not exposed.
 */
@Injectable()
export class ChatChannelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly publisher: ConnectEventPublisher,
    private readonly subscriptions: ConnectSubscriptionService,
  ) {}

  async listChannels(
    viewer: OperixViewer,
    query: ListChannelQueryDto,
  ): Promise<PaginatedChatChannelResponse> {
    const pagination = normalizePagination(query);
    const policy = toPolicyViewer(viewer);
    const teamScopeIds = teamScopeIdsForViewer(viewer);

    // Discoverability is not read access. This predicate decides which channel
    // cards a viewer may see; message content still requires a participant row
    // and, for TEAM channels, live Team membership.
    const where: Prisma.ChatChannelWhereInput = {
      OR: [
        { visibility: ChatChannelVisibility.ORGANIZATION },
        {
          visibility: ChatChannelVisibility.TEAM,
          teamId: { in: teamScopeIds },
        },
        {
          visibility: ChatChannelVisibility.PRIVATE,
          conversation: {
            participants: { some: { userId: viewer.userId } },
          },
        },
      ],
      ...(query.visibility ? { visibility: query.visibility } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.chatChannel.findMany({
        where,
        select: {
          ...chatChannelSelect,
          conversation: {
            select: {
              publicId: true,
              sequenceCounter: true,
              lastMessageAt: true,
              createdAt: true,
              participants: {
                where: { userId: viewer.userId },
                select: { role: true },
              },
              _count: { select: { participants: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      this.prisma.chatChannel.count({ where }),
    ]);

    const data: ChatChannelListItemResponse[] = rows.map((row) => {
      const viewerRole = row.conversation.participants[0]?.role ?? null;

      return {
        id: row.conversation.publicId,
        name: row.name,
        description: row.description,
        visibility: row.visibility,
        team: row.team ? { id: row.team.publicId, name: row.team.name } : null,
        owner: mapChatUser(row.owner),
        joined: viewerRole !== null,
        canJoin: canJoinChannel(policy, row),
        participantCount: row.conversation._count.participants,
        viewerRole,
        lastMessageAt: row.conversation.lastMessageAt?.toISOString() ?? null,
        createdAt: row.conversation.createdAt.toISOString(),
      };
    });

    return {
      data,
      meta: createPaginationMeta({
        page: pagination.page,
        limit: pagination.limit,
        total,
      }),
    };
  }

  async getChannel(
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<ChatChannelDetailResponse> {
    return this.loadDetail(this.prisma, viewer, conversationPublicId);
  }

  async createChannel(
    viewer: OperixViewer,
    dto: CreateChannelDto,
  ): Promise<ChatChannelDetailResponse> {
    const policy = toPolicyViewer(viewer);
    const team = await this.resolveTeamForCreation(policy, viewer, dto);

    if (!canCreateChannel(policy, dto.visibility, team?.id ?? null)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.CHANNEL_CREATION_FORBIDDEN,
        'You are not permitted to create a channel with this visibility.',
      );
    }

    const ownerId = this.resolveCreationOwner(viewer, team);

    // The conversation, channel row, owner participant and owner read position
    // commit together. The operational owner is always an eligible participant
    // so a successful creation cannot leave a channel nobody can manage.
    const created = await this.prisma.$transaction(async (tx) => {
      const conversation = await tx.chatConversation.create({
        data: { type: ChatConversationType.CHANNEL },
        select: { id: true, publicId: true, createdAt: true },
      });

      await tx.chatChannel.create({
        data: {
          conversationId: conversation.id,
          conversationType: ChatConversationType.CHANNEL,
          name: dto.name,
          description: dto.description ?? null,
          visibility: dto.visibility,
          teamId: team?.id ?? null,
          ownerId,
        },
      });

      await tx.chatParticipant.create({
        data: {
          conversationId: conversation.id,
          userId: ownerId,
          role: ChatParticipantRole.ADMIN,
        },
      });

      await tx.chatReadPosition.create({
        data: {
          conversationId: conversation.id,
          userId: ownerId,
          lastReadSequence: 0,
        },
      });

      const channel = await tx.chatChannel.findUniqueOrThrow({
        where: { conversationId: conversation.id },
        select: channelWithConversationSelect,
      });
      const participants = await tx.chatParticipant.findMany({
        where: { conversationId: conversation.id },
        select: chatParticipantSelect,
        orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
      });

      return { channel, participants };
    });

    // A Super Admin who created a TEAM channel is not a participant, so the
    // access signal belongs to the operational owner, not the creator.
    await this.publisher.publishConversationAccess(
      ownerId,
      created.channel.conversation.publicId,
      true,
    );

    const viewerIsOwner = ownerId === viewer.userId;

    return {
      id: created.channel.conversation.publicId,
      name: created.channel.name,
      description: created.channel.description,
      visibility: created.channel.visibility,
      team: created.channel.team
        ? {
            id: created.channel.team.publicId,
            name: created.channel.team.name,
          }
        : null,
      owner: mapChatUser(created.channel.owner),
      viewerRole: viewerIsOwner ? ChatParticipantRole.ADMIN : null,
      participants: created.participants.map(mapParticipant),
      lastMessageAt:
        created.channel.conversation.lastMessageAt?.toISOString() ?? null,
      sequenceCounter: created.channel.conversation.sequenceCounter.toString(),
      lastReadSequence: '0',
      unreadCount: 0,
      createdAt: created.channel.conversation.createdAt.toISOString(),
    };
  }

  async updateChannel(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: UpdateChannelDto,
  ): Promise<ChatChannelDetailResponse> {
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );
    const channel = await this.findChannelByConversationId(
      this.prisma,
      conversation.id,
    );

    this.access.assertChannelAdmin(
      viewer.userId,
      channel,
      conversation.participantRole,
    );

    const name = dto.name ?? undefined;
    const description = dto.description ?? undefined;

    if (name === undefined && description === undefined) {
      return this.loadDetail(this.prisma, viewer, conversationPublicId);
    }

    await this.prisma.chatChannel.update({
      where: { conversationId: conversation.id },
      data: {
        ...(name === undefined ? {} : { name }),
        ...(description === undefined ? {} : { description }),
      },
    });

    if (name !== undefined) {
      this.publisher.publishConversationDescriptor(conversationPublicId, name);
    }

    return this.loadDetail(this.prisma, viewer, conversationPublicId);
  }

  async joinChannel(
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<ChatChannelDetailResponse> {
    const channel =
      await this.findChannelByConversationPublicId(conversationPublicId);
    const policy = toPolicyViewer(viewer);

    if (channel.visibility === ChatChannelVisibility.PRIVATE) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.CHANNEL_NOT_JOINABLE,
        'Private channels can only be joined through an invitation.',
      );
    }

    if (
      channel.visibility === ChatChannelVisibility.TEAM &&
      !(await this.access.isTeamEligible(
        this.prisma,
        channel.teamId,
        viewer.userId,
      ))
    ) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.CHANNEL_NOT_JOINABLE,
        'You are not a current member of this Team.',
      );
    }

    if (!canJoinChannel(policy, channel)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.CHANNEL_NOT_JOINABLE,
        'You are not permitted to join this channel.',
      );
    }

    const existing = await this.prisma.chatParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: channel.conversationId,
          userId: viewer.userId,
        },
      },
      select: { role: true },
    });

    if (!existing) {
      let joined = false;

      try {
        await this.prisma.$transaction(async (tx) => {
          const conversation = await tx.chatConversation.findUniqueOrThrow({
            where: { id: channel.conversationId },
            select: { sequenceCounter: true },
          });

          await tx.chatParticipant.create({
            data: {
              conversationId: channel.conversationId,
              userId: viewer.userId,
              role: ChatParticipantRole.MEMBER,
            },
          });

          // History that predates the participant row is not unread: the read
          // position starts at the committed counter, not at zero.
          await tx.chatReadPosition.upsert({
            where: {
              conversationId_userId: {
                conversationId: channel.conversationId,
                userId: viewer.userId,
              },
            },
            create: {
              conversationId: channel.conversationId,
              userId: viewer.userId,
              lastReadSequence: conversation.sequenceCounter,
            },
            update: {},
          });
        });

        joined = true;
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
      }

      if (joined) {
        await this.publisher.publishConversationAccess(
          viewer.userId,
          channel.conversation.publicId,
          true,
        );
      }
    }

    return this.loadDetail(this.prisma, viewer, channel.conversation.publicId);
  }

  async addParticipant(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: AddChannelParticipantDto,
  ): Promise<ChatChannelDetailResponse> {
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );
    const channel = await this.findChannelByConversationId(
      this.prisma,
      conversation.id,
    );

    this.access.assertChannelAdmin(
      viewer.userId,
      channel,
      conversation.participantRole,
    );

    const target = await this.prisma.user.findUnique({
      where: { publicId: dto.userId },
      select: { id: true, status: true },
    });

    if (!target) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        CONNECT_ERROR_CODE.CHANNEL_PARTICIPANT_NOT_FOUND,
        'User not found.',
      );
    }

    if (target.status !== UserStatus.ACTIVE) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_TARGET_NOT_ELIGIBLE,
        'The invited account is not active.',
      );
    }

    if (
      channel.visibility === ChatChannelVisibility.TEAM &&
      !(await this.access.isUserEligibleForTeamChannel(
        this.prisma,
        channel.teamId,
        target.id,
      ))
    ) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_TARGET_NOT_ELIGIBLE,
        'The invited user is not a member of this Team.',
      );
    }

    const existing = await this.prisma.chatParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: target.id,
        },
      },
      select: { role: true },
    });

    if (!existing) {
      let added = false;

      try {
        await this.prisma.$transaction(async (tx) => {
          const current = await tx.chatConversation.findUniqueOrThrow({
            where: { id: conversation.id },
            select: { sequenceCounter: true },
          });

          await tx.chatParticipant.create({
            data: {
              conversationId: conversation.id,
              userId: target.id,
              role: ChatParticipantRole.MEMBER,
            },
          });

          await tx.chatReadPosition.upsert({
            where: {
              conversationId_userId: {
                conversationId: conversation.id,
                userId: target.id,
              },
            },
            create: {
              conversationId: conversation.id,
              userId: target.id,
              lastReadSequence: current.sequenceCounter,
            },
            update: {},
          });
        });

        added = true;
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
      }

      if (added) {
        await this.publisher.publishConversationAccess(
          target.id,
          conversationPublicId,
          true,
        );
      }
    }

    return this.loadDetail(this.prisma, viewer, conversationPublicId);
  }

  async removeParticipant(
    viewer: OperixViewer,
    conversationPublicId: string,
    userPublicId: string,
  ): Promise<ChatChannelDetailResponse> {
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );
    const channel = await this.findChannelByConversationId(
      this.prisma,
      conversation.id,
    );

    this.access.assertChannelAdmin(
      viewer.userId,
      channel,
      conversation.participantRole,
    );

    const target = await this.prisma.user.findUnique({
      where: { publicId: userPublicId },
      select: { id: true },
    });

    if (!target) {
      throw this.participantNotFound();
    }

    if (target.id === channel.ownerId) {
      throw this.ownerMustTransfer();
    }

    if (target.id === viewer.userId) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_SELF_ACTION_NOT_ALLOWED,
        'Use the leave endpoint to remove yourself from a channel.',
      );
    }

    const participant = await this.prisma.chatParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: target.id,
        },
      },
      select: { role: true },
    });

    if (!participant) {
      throw this.participantNotFound();
    }

    await this.removeMembership(conversation.id, target.id);
    await this.subscriptions.evictFromConversation(
      target.id,
      conversationPublicId,
    );

    return this.loadDetail(this.prisma, viewer, conversationPublicId);
  }

  async leaveChannel(
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<{ left: true }> {
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );
    const channel = await this.findChannelByConversationId(
      this.prisma,
      conversation.id,
    );

    if (channel.ownerId === viewer.userId) {
      throw this.ownerMustTransfer();
    }

    await this.removeMembership(conversation.id, viewer.userId);
    await this.subscriptions.evictFromConversation(
      viewer.userId,
      conversationPublicId,
    );

    return { left: true };
  }

  async transferOwnership(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: TransferChannelOwnershipDto,
  ): Promise<ChatChannelDetailResponse> {
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );
    const channel = await this.findChannelByConversationId(
      this.prisma,
      conversation.id,
    );

    if (channel.ownerId !== viewer.userId) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.CHANNEL_OWNER_ONLY,
        'Only the current channel owner may transfer ownership.',
      );
    }

    const target = await this.prisma.user.findUnique({
      where: { publicId: dto.userId },
      select: { id: true, status: true },
    });

    if (!target) {
      throw this.participantNotFound();
    }

    if (target.id === viewer.userId) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_SELF_ACTION_NOT_ALLOWED,
        'You already own this channel.',
      );
    }

    if (target.status !== UserStatus.ACTIVE) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_TARGET_NOT_ELIGIBLE,
        'The target account is not active.',
      );
    }

    const participant = await this.prisma.chatParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: target.id,
        },
      },
      select: { role: true },
    });

    if (!participant) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_TARGET_NOT_ELIGIBLE,
        'Ownership can only be transferred to an existing participant.',
      );
    }

    if (
      channel.visibility === ChatChannelVisibility.TEAM &&
      !(await this.access.isUserEligibleForTeamChannel(
        this.prisma,
        channel.teamId,
        target.id,
      ))
    ) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_TARGET_NOT_ELIGIBLE,
        'The target user is not a current member of this Team.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.chatChannel.update({
        where: { conversationId: conversation.id },
        data: { ownerId: target.id },
      });

      await tx.chatParticipant.updateMany({
        where: {
          conversationId: conversation.id,
          userId: { in: [viewer.userId, target.id] },
        },
        data: { role: ChatParticipantRole.MEMBER },
      });

      await tx.chatParticipant.update({
        where: {
          conversationId_userId: {
            conversationId: conversation.id,
            userId: target.id,
          },
        },
        data: { role: ChatParticipantRole.ADMIN },
      });
    });

    return this.loadDetail(this.prisma, viewer, conversationPublicId);
  }

  private async loadDetail(
    db: ConnectDb,
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<ChatChannelDetailResponse> {
    const conversation = await this.access.loadReadableConversation(
      db,
      viewer,
      conversationPublicId,
    );
    const channel = await this.findChannelByConversationId(db, conversation.id);
    const participants = await db.chatParticipant.findMany({
      where: { conversationId: conversation.id },
      select: chatParticipantSelect,
      orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
    });
    const readPosition = await db.chatReadPosition.findUnique({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: viewer.userId,
        },
      },
      select: { lastReadSequence: true },
    });
    const unreadCount = await countUnreadForConversation(
      db,
      viewer.userId,
      conversation.id,
    );

    return {
      id: channel.conversation.publicId,
      name: channel.name,
      description: channel.description,
      visibility: channel.visibility,
      team: channel.team
        ? { id: channel.team.publicId, name: channel.team.name }
        : null,
      owner: mapChatUser(channel.owner),
      viewerRole: conversation.participantRole,
      participants: participants.map(mapParticipant),
      lastMessageAt: channel.conversation.lastMessageAt?.toISOString() ?? null,
      sequenceCounter: channel.conversation.sequenceCounter.toString(),
      lastReadSequence: (readPosition?.lastReadSequence ?? 0n).toString(),
      unreadCount,
      createdAt: channel.conversation.createdAt.toISOString(),
    };
  }

  private async resolveTeamForCreation(
    policy: ChannelPolicyViewer,
    viewer: OperixViewer,
    dto: CreateChannelDto,
  ): Promise<{
    id: string;
    publicId: string;
    name: string;
    adminId: string;
    adminStatus: UserStatus;
  } | null> {
    // `@IsOptional()` accepts an explicit JSON `null`, so normalize it here
    // instead of passing null to a UUID lookup.
    const requestedTeamId = dto.teamId ?? undefined;

    if (dto.visibility !== ChatChannelVisibility.TEAM) {
      if (requestedTeamId !== undefined) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          APP_ERROR_CODE.VALIDATION_ERROR,
          'teamId is only valid for TEAM channels.',
        );
      }
      return null;
    }

    if (requestedTeamId === undefined) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'teamId is required for TEAM channels.',
      );
    }

    const team = await this.prisma.team.findUnique({
      where: { publicId: requestedTeamId },
      select: {
        id: true,
        publicId: true,
        name: true,
        adminId: true,
        admin: { select: { status: true } },
      },
    });

    if (!team) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        APP_ERROR_CODE.RESOURCE_NOT_FOUND,
        'Team not found.',
      );
    }

    if (
      viewer.role !== UserRole.SUPER_ADMIN &&
      !policy.administeredTeamIds.includes(team.id)
    ) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.CHANNEL_CREATION_FORBIDDEN,
        'You may only create a TEAM channel for a Team you administer.',
      );
    }

    return {
      id: team.id,
      publicId: team.publicId,
      name: team.name,
      adminId: team.adminId,
      adminStatus: team.admin.status,
    };
  }

  /**
   * A Super Admin may create a TEAM channel for a Team they do not administer,
   * but must not become a participant in it. The Team's current administrator
   * becomes the operational owner. When that administrator cannot own the
   * channel, creation is refused instead of committing an orphaned channel.
   */
  private resolveCreationOwner(
    viewer: OperixViewer,
    team: { adminId: string; adminStatus: UserStatus } | null,
  ): string {
    if (!team) {
      return viewer.userId;
    }

    const ownerId = resolveTeamChannelOwner({
      viewerId: viewer.userId,
      viewerRole: viewer.role,
      teamAdminId: team.adminId,
      teamAdminStatus: team.adminStatus,
    });

    if (!ownerId) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.CHANNEL_TEAM_ADMIN_UNAVAILABLE,
        'This Team has no active administrator who can own the channel.',
      );
    }

    return ownerId;
  }

  private async findChannelByConversationPublicId(
    conversationPublicId: string,
  ): Promise<ChannelRow> {
    const channel = await this.prisma.chatChannel.findFirst({
      where: { conversation: { publicId: conversationPublicId } },
      select: channelWithConversationSelect,
    });

    if (!channel) {
      throw channelNotFound();
    }

    return channel;
  }

  private async findChannelByConversationId(
    db: ConnectDb,
    conversationId: string,
  ): Promise<ChannelRow> {
    const channel = await db.chatChannel.findUnique({
      where: { conversationId },
      select: channelWithConversationSelect,
    });

    if (!channel) {
      throw channelNotFound();
    }

    return channel;
  }

  private async removeMembership(
    conversationId: string,
    userId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.chatReadPosition.deleteMany({
        where: { conversationId, userId },
      });
      await tx.chatParticipant.deleteMany({
        where: { conversationId, userId },
      });
    });
  }

  private participantNotFound(): AppException {
    return new AppException(
      HttpStatus.NOT_FOUND,
      CONNECT_ERROR_CODE.CHANNEL_PARTICIPANT_NOT_FOUND,
      'Channel participant not found.',
    );
  }

  private ownerMustTransfer(): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      CONNECT_ERROR_CODE.CHANNEL_OWNER_MUST_TRANSFER,
      'Transfer ownership before leaving a channel.',
    );
  }
}

export function toPolicyViewer(viewer: OperixViewer): ChannelPolicyViewer {
  return {
    userId: viewer.userId,
    role: viewer.role,
    teamId: viewer.scope.type === 'MEMBER' ? viewer.scope.teamId : null,
    administeredTeamIds:
      viewer.scope.type === 'ADMIN' ? viewer.scope.teamIds : [],
  };
}

export function teamScopeIdsForViewer(viewer: OperixViewer): string[] {
  if (viewer.scope.type === 'ADMIN') {
    return viewer.scope.teamIds;
  }

  if (viewer.scope.type === 'MEMBER' && viewer.scope.teamId) {
    return [viewer.scope.teamId];
  }

  return [];
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === PRISMA_UNIQUE_VIOLATION_CODE
  );
}
