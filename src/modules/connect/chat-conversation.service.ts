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
import { AppException } from '../../shared/errors/app.exception.js';
import {
  createPaginationMeta,
  normalizePagination,
} from '../../shared/pagination/pagination.helper.js';
import type { PaginationInput } from '../../shared/pagination/pagination.interface.js';
import {
  ChatAccessService,
  conversationNotFound,
  type ConnectDb,
} from './chat-access.service.js';
import {
  PRISMA_UNIQUE_VIOLATION_CODE,
  CONNECT_ERROR_CODE,
  CONNECT_RECIPIENT_DEFAULT_LIMIT,
  CONNECT_RECIPIENT_MAX_LIMIT,
} from './connect.constant.js';
import type {
  ChatConversationResponse,
  ChatMessagePreviewResponse,
  ChatRecipientListResponse,
  CreateDirectConversationResponse,
  PaginatedChatConversationResponse,
} from './connect.interface.js';
import {
  mapChannel,
  mapMessagePreview,
  mapParticipant,
  resolveConversationTitle,
} from './connect.mapper.js';
import { evaluateDirectMessageEligibility } from './connect-policy.js';
import {
  chatChannelSelect,
  chatParticipantSelect,
  chatTeamSummarySelect,
  chatUserSummarySelect,
} from './connect.select.js';
import { countUnreadByConversation } from './chat-unread.helper.js';
import type { ListRecipientQueryDto } from './dto/list-recipient-query.dto.js';
import type { CreateDirectConversationDto } from './dto/create-direct-conversation.dto.js';
import { ConnectEventPublisher } from './realtime/connect-event.publisher.js';

const conversationListSelect = {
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

type ConversationListRow = Prisma.ChatConversationGetPayload<{
  select: typeof conversationListSelect;
}>;

interface LastMessageRow {
  conversationId: string;
  publicId: string;
  sequence: bigint;
  body: string;
  createdAt: Date;
  authorPublicId: string;
  authorName: string;
  authorRole: UserRole;
  authorStatus: UserStatus;
}

/**
 * Direct conversations, the conversation list and eligible recipient
 * discovery.
 *
 * There is no conversation-delete or message-delete path in V1: the approved
 * policy has no retention decision yet, and a destructive endpoint must not be
 * invented. Conversation history is immutable once committed.
 */
@Injectable()
export class ChatConversationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly publisher: ConnectEventPublisher,
  ) {}

  async listRecipients(
    viewer: OperixViewer,
    query: ListRecipientQueryDto,
  ): Promise<ChatRecipientListResponse> {
    const descriptor = await this.access.loadViewerPolicyContext(
      this.prisma,
      viewer,
    );
    const limit = clampLimit(
      query.limit,
      CONNECT_RECIPIENT_DEFAULT_LIMIT,
      CONNECT_RECIPIENT_MAX_LIMIT,
    );
    const search = query.search?.trim();

    const eligibility = buildRecipientEligibilityWhere(descriptor);
    const where: Prisma.UserWhereInput = {
      status: UserStatus.ACTIVE,
      id: { not: viewer.userId },
      ...eligibility,
    };

    if (search) {
      where.AND = [
        {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { email: { contains: search, mode: 'insensitive' } },
          ],
        },
      ];
    }

    // Fetch one extra row to report `hasMore` without a second count query.
    const rows = await this.prisma.user.findMany({
      where,
      select: {
        ...chatUserSummarySelect,
        teamMembership: {
          select: {
            teamId: true,
            team: { select: chatTeamSummarySelect },
          },
        },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);

    return {
      data: page.map((row) => {
        const target = {
          userId: row.publicId,
          role: row.role,
          status: row.status,
          teamId: row.teamMembership?.teamId ?? null,
        };
        // The WHERE clause already encodes the policy, but eligibility is
        // re-evaluated per row so the response can never advertise an
        // ineligible recipient because of a future policy drift.
        return {
          id: row.publicId,
          name: row.name,
          role: row.role,
          team: row.teamMembership?.team
            ? {
                id: row.teamMembership.team.publicId,
                name: row.teamMembership.team.name,
              }
            : null,
          dmEligible:
            evaluateDirectMessageEligibility(
              {
                userId: descriptor.userId,
                role: descriptor.role,
                teamId: descriptor.teamId,
                teamAdminId: descriptor.teamAdminId,
                administeredTeamIds: descriptor.administeredTeamIds,
              },
              target,
            ) === null,
        };
      }),
      meta: {
        limit,
        hasMore: rows.length > limit,
      },
    };
  }

  async createDirectConversation(
    viewer: OperixViewer,
    dto: CreateDirectConversationDto,
  ): Promise<CreateDirectConversationResponse> {
    const descriptor = await this.access.loadViewerPolicyContext(
      this.prisma,
      viewer,
    );

    const target = await this.prisma.user.findUnique({
      where: { publicId: dto.userId },
      select: {
        id: true,
        publicId: true,
        role: true,
        status: true,
        teamMembership: { select: { teamId: true } },
      },
    });

    if (!target) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        CONNECT_ERROR_CODE.RECIPIENT_NOT_FOUND,
        'Recipient not found.',
      );
    }

    const denial = evaluateDirectMessageEligibility(
      {
        userId: descriptor.userId,
        role: descriptor.role,
        teamId: descriptor.teamId,
        teamAdminId: descriptor.teamAdminId,
        administeredTeamIds: descriptor.administeredTeamIds,
      },
      {
        userId: target.id,
        role: target.role,
        status: target.status,
        teamId: target.teamMembership?.teamId ?? null,
      },
    );

    if (denial === 'SELF') {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.SELF_CONVERSATION_NOT_ALLOWED,
        'You cannot start a direct conversation with yourself.',
      );
    }

    if (denial === 'TARGET_INACTIVE') {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.RECIPIENT_NOT_ACTIVE,
        'The recipient account is not active.',
      );
    }

    if (denial) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        CONNECT_ERROR_CODE.RECIPIENT_NOT_ELIGIBLE,
        'You are not permitted to start a direct conversation with this user.',
      );
    }

    const pairWhere: Prisma.ChatConversationWhereInput = {
      type: ChatConversationType.DIRECT,
      OR: [
        {
          directUserOneId: viewer.userId,
          directUserTwoId: target.id,
        },
        {
          directUserOneId: target.id,
          directUserTwoId: viewer.userId,
        },
      ],
    };

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.chatConversation.findFirst({
          where: pairWhere,
          select: { id: true },
        });

        if (existing) {
          return { conversationId: existing.id, created: false };
        }

        const created = await tx.chatConversation.create({
          data: {
            type: ChatConversationType.DIRECT,
            directUserOne: { connect: { id: viewer.userId } },
            directUserTwo: { connect: { id: target.id } },
          },
          select: { id: true },
        });

        // Both participant rows and both read positions are created in the same
        // transaction as the conversation. A DIRECT conversation therefore
        // never exists in a half-populated state that is visible to a reader.
        await tx.chatParticipant.createMany({
          data: [
            {
              conversationId: created.id,
              userId: viewer.userId,
              role: ChatParticipantRole.MEMBER,
            },
            {
              conversationId: created.id,
              userId: target.id,
              role: ChatParticipantRole.MEMBER,
            },
          ],
        });

        await tx.chatReadPosition.createMany({
          data: [
            { conversationId: created.id, userId: viewer.userId },
            { conversationId: created.id, userId: target.id },
          ],
        });

        return { conversationId: created.id, created: true };
      });

      const row = await this.prisma.chatConversation.findUnique({
        where: { id: result.conversationId },
        select: conversationListSelect,
      });

      if (!row) {
        throw conversationNotFound();
      }

      const conversation = await this.decorateConversation(row, viewer.userId);

      if (result.created) {
        // A new direct conversation becomes visible to the other participant's
        // open tabs without waiting for a refetch.
        await this.publisher.publishConversationAccess(
          viewer.userId,
          conversation.id,
          true,
        );
        await this.publisher.publishConversationAccess(
          target.id,
          conversation.id,
          true,
        );
      }

      return { conversation, created: result.created };
    } catch (error) {
      if (isUniqueViolation(error)) {
        // A concurrent request won the canonical `(LEAST, GREATEST)` pair
        // index. Return the winner instead of surfacing the constraint.
        const existing = await this.prisma.chatConversation.findFirst({
          where: pairWhere,
          select: conversationListSelect,
        });

        if (existing) {
          return {
            conversation: await this.decorateConversation(
              existing,
              viewer.userId,
            ),
            created: false,
          };
        }
      }

      throw error;
    }
  }

  async listConversations(
    viewer: OperixViewer,
    query: PaginationInput,
  ): Promise<PaginatedChatConversationResponse> {
    const pagination = normalizePagination(query);
    const teamScopeIds = viewerTeamScopeIds(viewer);

    // A stale TEAM participant row must never resurrect access after a Team
    // transfer, so the live Team scope is part of the list predicate itself.
    const where: Prisma.ChatConversationWhereInput = {
      participants: { some: { userId: viewer.userId } },
      OR: [
        { type: ChatConversationType.DIRECT },
        {
          channel: {
            is: {
              visibility: {
                in: [
                  ChatChannelVisibility.ORGANIZATION,
                  ChatChannelVisibility.PRIVATE,
                ],
              },
            },
          },
        },
        {
          channel: {
            is: {
              visibility: ChatChannelVisibility.TEAM,
              teamId: { in: teamScopeIds },
            },
          },
        },
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.chatConversation.findMany({
        where,
        select: conversationListSelect,
        orderBy: [
          { lastMessageAt: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        skip: pagination.skip,
        take: pagination.take,
      }),
      this.prisma.chatConversation.count({ where }),
    ]);

    const enriched = await this.enrichConversations(
      this.prisma,
      viewer.userId,
      rows.map((row) => row.id),
    );

    return {
      data: rows.map((row) =>
        this.buildConversationResponse(row, viewer.userId, enriched),
      ),
      meta: createPaginationMeta({
        page: pagination.page,
        limit: pagination.limit,
        total,
      }),
    };
  }

  async getConversation(
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<ChatConversationResponse> {
    const readable = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );

    const row = await this.prisma.chatConversation.findUnique({
      where: { id: readable.id },
      select: conversationListSelect,
    });

    if (!row) {
      throw conversationNotFound();
    }

    return this.decorateConversation(row, viewer.userId);
  }

  private async decorateConversation(
    row: ConversationListRow,
    viewerId: string,
  ): Promise<ChatConversationResponse> {
    const enriched = await this.enrichConversations(this.prisma, viewerId, [
      row.id,
    ]);

    return this.buildConversationResponse(row, viewerId, enriched);
  }

  private buildConversationResponse(
    row: ConversationListRow,
    viewerId: string,
    enriched: ConversationEnrichment,
  ): ChatConversationResponse {
    const viewerRole =
      row.participants.find((participant) => participant.userId === viewerId)
        ?.role ?? null;

    return {
      id: row.publicId,
      type: row.type,
      title: resolveConversationTitle(
        row.type,
        row.channel?.name ?? null,
        row.participants,
        viewerId,
      ),
      participants: row.participants.map(mapParticipant),
      channel: row.channel ? mapChannel(row.channel, viewerRole) : null,
      lastMessage: mapLastMessage(enriched.lastMessages.get(row.id)),
      lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
      sequenceCounter: row.sequenceCounter.toString(),
      lastReadSequence: (enriched.readPositions.get(row.id) ?? 0n).toString(),
      unreadCount: enriched.unread.get(row.id) ?? 0,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async enrichConversations(
    db: ConnectDb,
    viewerId: string,
    conversationIds: readonly string[],
  ): Promise<ConversationEnrichment> {
    if (conversationIds.length === 0) {
      return {
        lastMessages: new Map(),
        readPositions: new Map(),
        unread: new Map(),
      };
    }

    const [lastMessages, readPositions, unread] = await Promise.all([
      loadLastMessages(db, conversationIds),
      db.chatReadPosition.findMany({
        where: {
          userId: viewerId,
          conversationId: { in: [...conversationIds] },
        },
        select: { conversationId: true, lastReadSequence: true },
      }),
      countUnreadByConversation(db, viewerId, conversationIds),
    ]);

    return {
      lastMessages,
      readPositions: new Map(
        readPositions.map((position) => [
          position.conversationId,
          position.lastReadSequence,
        ]),
      ),
      unread,
    };
  }
}

interface ConversationEnrichment {
  lastMessages: Map<string, LastMessageRow>;
  readPositions: Map<string, bigint>;
  unread: Map<string, number>;
}

function mapLastMessage(
  row: LastMessageRow | undefined,
): ChatMessagePreviewResponse | null {
  if (!row) {
    return null;
  }

  return mapMessagePreview({
    publicId: row.publicId,
    sequence: row.sequence,
    body: row.body,
    createdAt: row.createdAt,
    author: {
      publicId: row.authorPublicId,
      name: row.authorName,
      role: row.authorRole,
      status: row.authorStatus,
    },
  });
}

async function loadLastMessages(
  db: ConnectDb,
  conversationIds: readonly string[],
): Promise<Map<string, LastMessageRow>> {
  if (conversationIds.length === 0) {
    return new Map();
  }

  const rows = await db.$queryRaw<LastMessageRow[]>(Prisma.sql`
    SELECT DISTINCT ON (m."conversationId")
      m."conversationId" AS "conversationId",
      m."public_id" AS "publicId",
      m."sequence" AS "sequence",
      m."body" AS "body",
      m."createdAt" AS "createdAt",
      u."public_id" AS "authorPublicId",
      u."name" AS "authorName",
      u."role" AS "authorRole",
      u."status" AS "authorStatus"
    FROM "chat_message" m
    JOIN "user" u ON u."id" = m."authorId"
    WHERE m."conversationId" IN (${Prisma.join([...conversationIds])})
    ORDER BY m."conversationId", m."sequence" DESC
  `);

  return new Map(rows.map((row) => [row.conversationId, row]));
}

function buildRecipientEligibilityWhere(descriptor: {
  role: UserRole;
  teamId: string | null;
  teamAdminId: string | null;
  administeredTeamIds: readonly string[];
}): Pick<Prisma.UserWhereInput, 'OR'> {
  if (descriptor.role === UserRole.SUPER_ADMIN) {
    return {};
  }

  if (descriptor.role === UserRole.ADMIN) {
    return {
      OR: [
        { role: { in: [UserRole.SUPER_ADMIN, UserRole.ADMIN] } },
        {
          role: UserRole.MEMBER,
          teamMembership: {
            is: { teamId: { in: [...descriptor.administeredTeamIds] } },
          },
        },
      ],
    };
  }

  const options: Prisma.UserWhereInput[] = [{ role: UserRole.SUPER_ADMIN }];

  if (descriptor.teamAdminId) {
    options.push({ id: descriptor.teamAdminId, role: UserRole.ADMIN });
  }

  if (descriptor.teamId) {
    options.push({
      role: UserRole.MEMBER,
      teamMembership: { is: { teamId: descriptor.teamId } },
    });
  }

  return { OR: options };
}

function viewerTeamScopeIds(viewer: OperixViewer): string[] {
  if (viewer.scope.type === 'ADMIN') {
    return viewer.scope.teamIds;
  }

  if (viewer.scope.type === 'MEMBER' && viewer.scope.teamId) {
    return [viewer.scope.teamId];
  }

  return [];
}

function clampLimit(
  value: number | undefined,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined || value <= 0) {
    return fallback;
  }

  return Math.min(value, maximum);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === PRISMA_UNIQUE_VIOLATION_CODE
  );
}

export { isUniqueViolation };
