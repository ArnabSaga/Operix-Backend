import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { PrismaTransactionClient } from '../../shared/database/transaction-client.type.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { ChatAccessService } from './chat-access.service.js';
import {
  createDirectMessageNotification,
  type DirectMessageNotificationResult,
} from './chat-notification.js';
import {
  CONNECT_ERROR_CODE,
  CONNECT_MESSAGE_DEFAULT_PAGE_SIZE,
  CONNECT_MESSAGE_MAX_PAGE_SIZE,
  PRISMA_UNIQUE_VIOLATION_CODE,
} from './connect.constant.js';
import type {
  ChatMessagePageResponse,
  SendMessageResponse,
} from './connect.interface.js';
import { mapMessage } from './connect.mapper.js';
import { chatMessageSelect } from './connect.select.js';
import { parseSequenceCursor } from './chat-unread.helper.js';
import type { ListMessagesQueryDto } from './dto/list-messages-query.dto.js';
import type { SendMessageDto } from './dto/send-message.dto.js';
import { ConnectEventPublisher } from './realtime/connect-event.publisher.js';

const messageWithConversationSelect = {
  conversationId: true,
  ...chatMessageSelect,
} satisfies Prisma.ChatMessageSelect;

type MessageRow = Prisma.ChatMessageGetPayload<{
  select: typeof messageWithConversationSelect;
}>;

type Direction = 'older' | 'newer';

/**
 * Internal transaction outcome. `delivery` is the CONNECT-N1 notification that
 * must be published only after commit; it is deliberately stripped from the
 * public `SendMessageResponse` returned to the caller.
 */
interface SendMessageOutcome {
  message: SendMessageResponse['message'];
  created: boolean;
  delivery: DirectMessageNotificationResult | null;
}

/**
 * The authoritative message write and history read path.
 *
 * Sending is the only place a sequence is allocated. The allocation is a
 * transactional `UPDATE ... RETURNING` on the conversation row: the row lock
 * serializes concurrent senders, so `sequence` order matches commit order and a
 * rolled-back send releases its sequence with the rest of the transaction.
 */
@Injectable()
export class ChatMessageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly publisher: ConnectEventPublisher,
  ) {}

  async sendMessage(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: SendMessageDto,
  ): Promise<SendMessageResponse> {
    const body = dto.body.trim();
    const clientMessageId = dto.clientMessageId.trim();

    try {
      const result = await this.prisma.$transaction(
        async (tx): Promise<SendMessageOutcome> => {
          const conversation = await this.access.loadReadableConversation(
            tx,
            viewer,
            conversationPublicId,
          );

          this.access.assertConversationAcceptsMessages(
            conversation,
            viewer.userId,
          );

          const existing = await tx.chatMessage.findUnique({
            where: {
              authorId_clientMessageId: {
                authorId: viewer.userId,
                clientMessageId,
              },
            },
            select: messageWithConversationSelect,
          });

          if (existing) {
            return {
              ...this.resolveIdempotentReplay(
                existing,
                conversation.id,
                body,
                conversationPublicId,
                viewer.userId,
              ),
              delivery: null,
            };
          }

          const sequence = await allocateSequence(tx, conversation.id);

          const created = await tx.chatMessage.create({
            data: {
              conversationId: conversation.id,
              authorId: viewer.userId,
              body,
              clientMessageId,
              sequence,
            },
            select: messageWithConversationSelect,
          });

          // CONNECT-N1: a DIRECT message and its recipient notification are
          // written in the same transaction. A rollback leaves neither behind, a
          // duplicate clientMessageId never reaches this branch, and the recipient
          // is derived from the stored conversation endpoints, never from input.
          const delivery = await createDirectMessageNotification(tx, {
            conversation,
            actor: { id: viewer.userId, name: created.author.name },
          });

          return {
            message: mapMessage(created, viewer.userId, conversationPublicId),
            created: true,
            delivery,
          };
        },
      );

      // Emitted only after the transaction that allocated the sequence, inserted
      // the row and wrote the notification has committed. A rollback therefore
      // cannot leak an event, and a broadcast failure cannot invalidate the
      // stored message or notification.
      if (result.created) {
        await this.publisher.publishMessageCreated(
          conversationPublicId,
          result.message,
        );

        if (result.delivery) {
          await this.publisher.publishNotificationCreated(
            result.delivery.recipientId,
            result.delivery.notification,
          );
        }
      }

      return { message: result.message, created: result.created };
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Concurrent retry with the same clientMessageId: the losing
        // transaction rolled back its sequence allocation, and the winner is
        // now committed. Return it when the content matches.
        const existing = await this.prisma.chatMessage.findUnique({
          where: {
            authorId_clientMessageId: {
              authorId: viewer.userId,
              clientMessageId,
            },
          },
          select: messageWithConversationSelect,
        });

        if (existing) {
          const conversation = await this.access.loadReadableConversation(
            this.prisma,
            viewer,
            conversationPublicId,
          );

          return this.resolveIdempotentReplay(
            existing,
            conversation.id,
            body,
            conversationPublicId,
            viewer.userId,
          );
        }
      }

      throw error;
    }
  }

  async listMessages(
    viewer: OperixViewer,
    conversationPublicId: string,
    query: ListMessagesQueryDto,
  ): Promise<ChatMessagePageResponse> {
    if (query.before !== undefined && query.after !== undefined) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        CONNECT_ERROR_CODE.READ_SEQUENCE_INVALID,
        'before and after cannot be used together.',
      );
    }

    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );

    const limit = clampLimit(query.limit);
    const direction: Direction = query.after !== undefined ? 'newer' : 'older';
    const cursor =
      query.after !== undefined
        ? parseSequenceCursor(query.after, 'after')
        : query.before !== undefined
          ? parseSequenceCursor(query.before, 'before')
          : null;

    const where: Prisma.ChatMessageWhereInput = {
      conversationId: conversation.id,
    };

    if (cursor !== null && direction === 'newer') {
      where.sequence = { gt: cursor };
    }

    if (cursor !== null && direction === 'older') {
      where.sequence = { lt: cursor };
    }

    const rows = await this.prisma.chatMessage.findMany({
      where,
      select: messageWithConversationSelect,
      orderBy: { sequence: direction === 'newer' ? 'asc' : 'desc' },
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const ordered = direction === 'newer' ? page : [...page].reverse();
    const data = ordered.map((row) =>
      mapMessage(row, viewer.userId, conversationPublicId),
    );

    const first = ordered[0];
    const last = ordered[ordered.length - 1];

    return {
      data,
      meta: {
        limit,
        hasMore,
        nextOlderCursor:
          direction === 'older'
            ? hasMore && first
              ? first.sequence.toString()
              : null
            : first
              ? first.sequence.toString()
              : null,
        nextNewerCursor:
          direction === 'newer'
            ? hasMore && last
              ? last.sequence.toString()
              : null
            : last
              ? last.sequence.toString()
              : null,
      },
    };
  }

  private resolveIdempotentReplay(
    existing: MessageRow,
    conversationId: string,
    body: string,
    conversationPublicId: string,
    viewerId: string,
  ): SendMessageResponse {
    if (existing.conversationId !== conversationId || existing.body !== body) {
      throw new AppException(
        HttpStatus.CONFLICT,
        CONNECT_ERROR_CODE.MESSAGE_ID_REUSED,
        'This clientMessageId was already used for a different message.',
      );
    }

    return {
      message: mapMessage(existing, viewerId, conversationPublicId),
      created: false,
    };
  }
}

async function allocateSequence(
  tx: PrismaService | PrismaTransactionClient,
  conversationId: string,
): Promise<bigint> {
  const rows = await tx.$queryRaw<{ sequenceCounter: bigint }[]>(
    Prisma.sql`
      UPDATE "chat_conversation"
      SET "sequenceCounter" = "sequenceCounter" + 1,
          "lastMessageAt" = CURRENT_TIMESTAMP,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = ${conversationId}
      RETURNING "sequenceCounter"
    `,
  );

  const row = rows[0];

  if (!row) {
    throw new Error('Conversation disappeared during message allocation.');
  }

  return row.sequenceCounter;
}

function clampLimit(value: number | undefined): number {
  if (value === undefined || value <= 0) {
    return CONNECT_MESSAGE_DEFAULT_PAGE_SIZE;
  }

  return Math.min(value, CONNECT_MESSAGE_MAX_PAGE_SIZE);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === PRISMA_UNIQUE_VIOLATION_CODE
  );
}
