import { HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { AppException } from '../../shared/errors/app.exception.js';
import { ChatAccessService } from './chat-access.service.js';
import { CONNECT_ERROR_CODE } from './connect.constant.js';
import type { ReactionMutationResponse } from './connect.interface.js';
import { aggregateReactions } from './connect.mapper.js';
import { assertReactionEmoji } from './dto/add-reaction.dto.js';
import { ConnectEventPublisher } from './realtime/connect-event.publisher.js';

/**
 * Reactions are idempotent by construction: the primary key is
 * `(messageId, userId, emoji)`, so a repeated add is a no-op and a repeated
 * remove deletes nothing. Real-time broadcast is CONNECT-B3.
 *
 * CONNECT-B4 hardened one contract detail: both mutations now publish only when
 * the committed statement actually changed a row. Previously a duplicate add
 * re-broadcast `reaction:changed {action: 'ADDED'}` for a state that had not
 * changed.
 */
@Injectable()
export class ChatReactionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly publisher: ConnectEventPublisher,
  ) {}

  async addReaction(
    viewer: OperixViewer,
    conversationPublicId: string,
    messagePublicId: string,
    emojiValue: string,
  ): Promise<ReactionMutationResponse> {
    const emoji = emojiValue.trim();
    assertReactionEmoji(emoji);

    const messageId = await this.resolveAuthorizedMessage(
      viewer,
      conversationPublicId,
      messagePublicId,
    );

    // `ON CONFLICT DO NOTHING` on the `(messageId, userId, emoji)` primary key.
    // A repeated add is a successful no-op, and the returned count tells us
    // whether anything actually changed so a duplicate request cannot emit a
    // spurious ADDED broadcast.
    const inserted = await this.prisma.chatReaction.createMany({
      data: [{ messageId, userId: viewer.userId, emoji }],
      skipDuplicates: true,
    });

    const reactions = await this.loadReactionSummary(messageId, viewer.userId);

    if (inserted.count > 0) {
      await this.publish(
        conversationPublicId,
        messagePublicId,
        viewer.userId,
        emoji,
        'ADDED',
        reactions,
      );
    }

    return {
      messageId: messagePublicId,
      reactions,
    };
  }

  async removeReaction(
    viewer: OperixViewer,
    conversationPublicId: string,
    messagePublicId: string,
    emojiValue: string,
  ): Promise<ReactionMutationResponse> {
    const emoji = emojiValue.trim();
    assertReactionEmoji(emoji);

    const messageId = await this.resolveAuthorizedMessage(
      viewer,
      conversationPublicId,
      messagePublicId,
    );

    const removed = await this.prisma.chatReaction.deleteMany({
      where: { messageId, userId: viewer.userId, emoji },
    });

    const reactions = await this.loadReactionSummary(messageId, viewer.userId);

    if (removed.count > 0) {
      await this.publish(
        conversationPublicId,
        messagePublicId,
        viewer.userId,
        emoji,
        'REMOVED',
        reactions,
      );
    }

    return {
      messageId: messagePublicId,
      reactions,
    };
  }

  /** Broadcasts a committed reaction change; failures never fail the mutation. */
  private async publish(
    conversationPublicId: string,
    messagePublicId: string,
    actorUserId: string,
    emoji: string,
    action: 'ADDED' | 'REMOVED',
    reactions: Awaited<ReturnType<ChatReactionService['loadReactionSummary']>>,
  ): Promise<void> {
    await this.publisher.publishReactionChanged({
      conversationPublicId,
      messageId: messagePublicId,
      actorUserId,
      emoji,
      action,
      reactions,
    });
  }

  private async resolveAuthorizedMessage(
    viewer: OperixViewer,
    conversationPublicId: string,
    messagePublicId: string,
  ): Promise<string> {
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );

    // Scoping by conversation prevents a valid message id from another
    // conversation being mutated through this route (IDOR).
    const message = await this.prisma.chatMessage.findFirst({
      where: {
        publicId: messagePublicId,
        conversationId: conversation.id,
      },
      select: { id: true },
    });

    if (!message) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        CONNECT_ERROR_CODE.MESSAGE_NOT_FOUND,
        'Message not found.',
      );
    }

    return message.id;
  }

  private async loadReactionSummary(messageId: string, viewerId: string) {
    const rows = await this.prisma.chatReaction.findMany({
      where: { messageId },
      select: { emoji: true, userId: true },
    });

    return aggregateReactions(rows, viewerId);
  }
}
