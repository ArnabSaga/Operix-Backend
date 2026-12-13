import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { ChatAccessService } from './chat-access.service.js';
import { CONNECT_ERROR_CODE } from './connect.constant.js';
import type { MarkReadResponse } from './connect.interface.js';
import {
  countUnreadForConversation,
  parseSequenceCursor,
} from './chat-unread.helper.js';
import type { MarkReadDto } from './dto/mark-read.dto.js';
import { ConnectEventPublisher } from './realtime/connect-event.publisher.js';

/**
 * Read receipts.
 *
 * A cursor is accepted only when it points at a committed message in the same
 * conversation. It is never clamped: accepting an arbitrary large cursor would
 * let a caller erase unread state. Advancing uses a single
 * `GREATEST(lastReadSequence, $3)` statement, so concurrent tabs can never move
 * the position backwards.
 */
@Injectable()
export class ChatReadPositionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly publisher: ConnectEventPublisher,
  ) {}

  async markRead(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: MarkReadDto,
  ): Promise<MarkReadResponse> {
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );

    const sequence = parseSequenceCursor(dto.sequence, 'sequence');

    if (sequence > conversation.sequenceCounter) {
      throw this.invalidSequence();
    }

    if (sequence > 0n) {
      const message = await this.prisma.chatMessage.findUnique({
        where: {
          conversationId_sequence: {
            conversationId: conversation.id,
            sequence,
          },
        },
        select: { id: true },
      });

      if (!message) {
        throw this.invalidSequence();
      }
    }

    const rows = await this.prisma.$queryRaw<
      { lastReadSequence: bigint; lastReadAt: Date }[]
    >(Prisma.sql`
      INSERT INTO "chat_read_position"
        ("conversationId", "userId", "lastReadSequence", "lastReadAt", "updatedAt")
      VALUES
        (${conversation.id}, ${viewer.userId}, ${sequence.toString()}::bigint, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("conversationId", "userId") DO UPDATE
      SET "lastReadSequence" = GREATEST(
            "chat_read_position"."lastReadSequence",
            EXCLUDED."lastReadSequence"
          ),
          "lastReadAt" = CASE
            WHEN EXCLUDED."lastReadSequence" > "chat_read_position"."lastReadSequence"
              THEN CURRENT_TIMESTAMP
              ELSE "chat_read_position"."lastReadAt"
          END,
          "updatedAt" = CURRENT_TIMESTAMP
      RETURNING "lastReadSequence", "lastReadAt"
    `);

    const position = rows[0];

    if (!position) {
      throw new Error('Read position upsert returned no row.');
    }

    const response = {
      lastReadSequence: position.lastReadSequence.toString(),
      lastReadAt: position.lastReadAt.toISOString(),
      unreadCount: await countUnreadForConversation(
        this.prisma,
        viewer.userId,
        conversation.id,
      ),
    };

    // The position is committed at this point; the event carries the stored
    // monotonic value, never the requested one.
    await this.publisher.publishReadUpdated(
      conversationPublicId,
      viewer.userId,
      {
        lastReadSequence: response.lastReadSequence,
        lastReadAt: response.lastReadAt,
      },
    );

    return response;
  }

  private invalidSequence(): AppException {
    return new AppException(
      HttpStatus.BAD_REQUEST,
      CONNECT_ERROR_CODE.READ_SEQUENCE_INVALID,
      'The read cursor must reference an existing message in this conversation.',
    );
  }
}
