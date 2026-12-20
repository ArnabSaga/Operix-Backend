import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  AssistantMessageRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import type {
  AssistantMessage,
  AssistantConversation,
} from '../../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AiService } from '../../shared/ai/ai.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import {
  createPaginationMeta,
  normalizePagination,
} from '../../shared/pagination/pagination.helper.js';
import type { PaginationQueryDto } from '../../shared/pagination/pagination.dto.js';
import { AssistantService } from './assistant.service.js';
import {
  ASSISTANT_CONVERSATION_DEFAULT_TITLE,
  ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH,
  ASSISTANT_ERROR_CODE,
  ASSISTANT_HISTORY_MAX_MESSAGES,
  ASSISTANT_MESSAGE_MAX_LENGTH,
  ASSISTANT_MESSAGE_MIN_LENGTH,
} from './assistant-conversation.constant.js';
import { buildAssistantConversationHistory } from './assistant-conversation-history.js';
import type {
  AssistantConversationResponse,
  AssistantMessageResponse,
  PaginatedAssistantConversationsResponse,
  PaginatedAssistantMessagesResponse,
  SendAssistantMessageResponse,
} from './assistant-conversation.interface.js';
import type { AskOperixResponse } from './assistant.interface.js';
import type { CreateAssistantConversationDto } from './dto/create-assistant-conversation.dto.js';
import type { DeleteAssistantConversationQueryDto } from './dto/delete-assistant-conversation.dto.js';
import type { RenameAssistantConversationDto } from './dto/rename-assistant-conversation.dto.js';
import type { SendAssistantMessageDto } from './dto/send-assistant-message.dto.js';

const conversationSelect = {
  publicId: true,
  title: true,
  createdAt: true,
  updatedAt: true,
  lastMessageAt: true,
} satisfies Prisma.AssistantConversationSelect;

const ownedConversationSelect = {
  id: true,
  ...conversationSelect,
} satisfies Prisma.AssistantConversationSelect;

const messageSelect = {
  publicId: true,
  sequence: true,
  role: true,
  content: true,
  response: true,
  createdAt: true,
} satisfies Prisma.AssistantMessageSelect;

type ConversationRow = Prisma.AssistantConversationGetPayload<{
  select: typeof conversationSelect;
}>;

type OwnedConversationRow = Prisma.AssistantConversationGetPayload<{
  select: typeof ownedConversationSelect;
}>;

type MessageRow = Prisma.AssistantMessageGetPayload<{
  select: typeof messageSelect;
}>;

/**
 * AI-OPS-B1 — persistent private Open Ops conversations.
 *
 * Every read and mutation resolves the conversation with
 * `{ publicId, ownerId: viewer.userId }`, so another account's identifier is
 * indistinguishable from a missing one (privacy-safe 404) and a Super Admin
 * has no bypass. Messages are persisted only as a complete user/assistant pair
 * after the existing Ask Operix pipeline returns a validated response; a
 * provider failure stores nothing and consumes no conversation sequence.
 *
 * The conversation tables are the only writes in this service. It never
 * creates, updates or deletes Task, Submission, Review, Notification, Activity,
 * Inventory, Team or Membership rows.
 */
@Injectable()
export class AssistantConversationService {
  private readonly logger = new Logger(AssistantConversationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly assistantService: AssistantService,
    private readonly aiService: AiService,
  ) {}

  async createConversation(
    viewer: OperixViewer,
    dto: CreateAssistantConversationDto,
  ): Promise<AssistantConversationResponse> {
    const title = normalizeTitle(dto.title);
    const created = await this.prisma.assistantConversation.create({
      data: {
        ownerId: viewer.userId,
        title,
      },
      select: conversationSelect,
    });

    return mapConversation(created);
  }

  async listConversations(
    viewer: OperixViewer,
    query: PaginationQueryDto,
  ): Promise<PaginatedAssistantConversationsResponse> {
    const pagination = normalizePagination(query);
    const where: Prisma.AssistantConversationWhereInput = {
      ownerId: viewer.userId,
    };
    const [rows, total] = await Promise.all([
      this.prisma.assistantConversation.findMany({
        where,
        select: conversationSelect,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: pagination.skip,
        take: pagination.take,
      }),
      this.prisma.assistantConversation.count({ where }),
    ]);

    return {
      data: rows.map(mapConversation),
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
  ): Promise<AssistantConversationResponse> {
    const conversation = await this.findOwnedConversation(
      viewer.userId,
      conversationPublicId,
    );
    return mapConversation(conversation);
  }

  async renameConversation(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: RenameAssistantConversationDto,
  ): Promise<AssistantConversationResponse> {
    const title = normalizeTitle(dto.title);
    const updated = await this.prisma.assistantConversation.updateMany({
      where: {
        publicId: conversationPublicId,
        ownerId: viewer.userId,
      },
      data: { title, updatedAt: new Date() },
    });
    if (updated.count === 0) throw conversationNotFound();

    const conversation = await this.prisma.assistantConversation.findFirst({
      where: { publicId: conversationPublicId, ownerId: viewer.userId },
      select: conversationSelect,
    });
    if (!conversation) throw conversationNotFound();
    return mapConversation(conversation);
  }

  async deleteConversation(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: DeleteAssistantConversationQueryDto,
  ): Promise<{ id: string; deleted: true }> {
    if (dto.confirm !== true) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        APP_ERROR_CODE.VALIDATION_ERROR,
        'confirm must be true to delete a conversation.',
      );
    }

    const deleted = await this.prisma.assistantConversation.deleteMany({
      where: {
        publicId: conversationPublicId,
        ownerId: viewer.userId,
      },
    });
    if (deleted.count === 0) throw conversationNotFound();

    return { id: conversationPublicId, deleted: true };
  }

  async listMessages(
    viewer: OperixViewer,
    conversationPublicId: string,
    query: PaginationQueryDto,
  ): Promise<PaginatedAssistantMessagesResponse> {
    const conversation = await this.findOwnedConversation(
      viewer.userId,
      conversationPublicId,
    );
    const pagination = normalizePagination(query);
    const where: Prisma.AssistantMessageWhereInput = {
      conversationId: conversation.id,
    };
    const [rows, total] = await Promise.all([
      this.prisma.assistantMessage.findMany({
        where,
        select: messageSelect,
        orderBy: { sequence: 'asc' },
        skip: pagination.skip,
        take: pagination.take,
      }),
      this.prisma.assistantMessage.count({ where }),
    ]);

    return {
      data: rows.map((row) => mapMessage(row, conversation.publicId)),
      meta: createPaginationMeta({
        page: pagination.page,
        limit: pagination.limit,
        total,
      }),
    };
  }

  async sendMessage(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: SendAssistantMessageDto,
  ): Promise<SendAssistantMessageResponse> {
    const startedAt = Date.now();
    const content = normalizeMessageContent(dto.content);
    await this.assertViewerActive(viewer);
    const conversation = await this.findOwnedConversation(
      viewer.userId,
      conversationPublicId,
    );

    // Resolve ownership and account status before disclosing AI-disabled state
    // or consuming provider quota.
    this.aiService.assertEnabled();

    const historyRows = await this.prisma.assistantMessage.findMany({
      where: { conversationId: conversation.id },
      select: { role: true, content: true },
      orderBy: { sequence: 'desc' },
      take: ASSISTANT_HISTORY_MAX_MESSAGES,
    });
    const history = buildAssistantConversationHistory(historyRows.reverse());

    const answer = await this.assistantService.askWithHistory(
      viewer,
      content,
      history,
    );
    const assistantContent = answer.answer ?? answer.clarification;
    if (typeof assistantContent !== 'string' || assistantContent.length === 0) {
      throw new AppException(
        HttpStatus.BAD_GATEWAY,
        APP_ERROR_CODE.AI_RESPONSE_INVALID,
        'The AI response could not be used. Please try again.',
      );
    }

    const result = await this.persistTurn({
      viewer,
      conversation,
      userContent: content,
      assistantContent,
      answer,
    });

    this.logger.log(
      JSON.stringify({
        event: 'open_ops_message_completed',
        feature: 'OPEN_OPS_CHAT',
        viewerRole: viewer.role,
        status: answer.status,
        intent: answer.meta.intent,
        historyMessages: history.length,
        attempts: answer.meta.attempts,
        latencyMs: Date.now() - startedAt,
        outcome: 'success',
      }),
    );

    return result;
  }

  private async persistTurn(input: {
    viewer: OperixViewer;
    conversation: OwnedConversationRow;
    userContent: string;
    assistantContent: string;
    answer: AskOperixResponse;
  }): Promise<SendAssistantMessageResponse> {
    const { viewer, conversation, userContent, assistantContent, answer } =
      input;
    const committedAt = new Date();

    return this.prisma.$transaction(async (tx) => {
      const owner = await tx.user.findUnique({
        where: { id: viewer.userId },
        select: { status: true },
      });
      if (!owner) {
        throw new AppException(
          HttpStatus.UNAUTHORIZED,
          APP_ERROR_CODE.AUTH_REQUIRED,
          'Authentication required.',
        );
      }
      assertUserActive(owner.status);

      const updated = await tx.assistantConversation.updateMany({
        where: {
          id: conversation.id,
          publicId: conversation.publicId,
          ownerId: viewer.userId,
        },
        data: {
          sequenceCounter: { increment: 2 },
          lastMessageAt: committedAt,
          updatedAt: committedAt,
        },
      });
      if (updated.count === 0) throw conversationNotFound();

      const current = await tx.assistantConversation.findUnique({
        where: { id: conversation.id },
        select: {
          ...conversationSelect,
          sequenceCounter: true,
        },
      });
      if (!current) throw conversationNotFound();

      const assistantSequence = current.sequenceCounter;
      const userSequence = assistantSequence - 1;

      const userMessage = await tx.assistantMessage.create({
        data: {
          conversationId: conversation.id,
          sequence: userSequence,
          role: AssistantMessageRole.USER,
          content: userContent,
          createdAt: committedAt,
        },
        select: messageSelect,
      });
      const assistantMessage = await tx.assistantMessage.create({
        data: {
          conversationId: conversation.id,
          sequence: assistantSequence,
          role: AssistantMessageRole.ASSISTANT,
          content: assistantContent,
          answerStatus: answer.status,
          response: answer as unknown as Prisma.InputJsonValue,
          createdAt: committedAt,
        },
        select: messageSelect,
      });

      return {
        conversation: mapConversation(current),
        userMessage: mapMessage(userMessage, current.publicId),
        assistantMessage: mapMessage(assistantMessage, current.publicId),
      };
    });
  }

  private async findOwnedConversation(
    userId: string,
    conversationPublicId: string,
  ): Promise<OwnedConversationRow> {
    const conversation = await this.prisma.assistantConversation.findFirst({
      where: { publicId: conversationPublicId, ownerId: userId },
      select: ownedConversationSelect,
    });
    if (!conversation) throw conversationNotFound();
    return conversation;
  }

  private async assertViewerActive(viewer: OperixViewer): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: viewer.userId },
      select: { status: true },
    });
    if (!user) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        APP_ERROR_CODE.AUTH_REQUIRED,
        'Authentication required.',
      );
    }
    assertUserActive(user.status);
  }
}

function assertUserActive(status: UserStatus): void {
  if (status === UserStatus.ACTIVE) return;
  if (status === UserStatus.INACTIVE) {
    throw new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.ACCOUNT_INACTIVE,
      'This account is inactive.',
    );
  }
  throw new AppException(
    HttpStatus.FORBIDDEN,
    APP_ERROR_CODE.ACCOUNT_SUSPENDED,
    'This account is suspended.',
  );
}

function normalizeTitle(value: string | undefined): string {
  const title =
    value === undefined ? ASSISTANT_CONVERSATION_DEFAULT_TITLE : value.trim();
  if (
    title.length === 0 ||
    title.length > ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH
  ) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      APP_ERROR_CODE.VALIDATION_ERROR,
      `title must be 1 to ${ASSISTANT_CONVERSATION_TITLE_MAX_LENGTH} characters.`,
    );
  }
  return title;
}

function normalizeMessageContent(value: string): string {
  const content = value.trim();
  if (
    content.length < ASSISTANT_MESSAGE_MIN_LENGTH ||
    content.length > ASSISTANT_MESSAGE_MAX_LENGTH
  ) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      APP_ERROR_CODE.VALIDATION_ERROR,
      `content must be ${ASSISTANT_MESSAGE_MIN_LENGTH} to ${ASSISTANT_MESSAGE_MAX_LENGTH} characters.`,
    );
  }
  return content;
}

function conversationNotFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    ASSISTANT_ERROR_CODE.CONVERSATION_NOT_FOUND,
    'Conversation not found.',
  );
}

function mapConversation(
  conversation: ConversationRow | OwnedConversationRow | AssistantConversation,
): AssistantConversationResponse {
  return {
    id: conversation.publicId,
    title: conversation.title,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
    lastMessageAt: conversation.lastMessageAt?.toISOString() ?? null,
  };
}

function mapMessage(
  message: MessageRow | AssistantMessage,
  conversationPublicId: string,
): AssistantMessageResponse {
  const response =
    message.role === AssistantMessageRole.ASSISTANT && message.response !== null
      ? (message.response as unknown as AskOperixResponse)
      : null;
  return {
    id: message.publicId,
    conversationId: conversationPublicId,
    sequence: message.sequence,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
    response,
  };
}
