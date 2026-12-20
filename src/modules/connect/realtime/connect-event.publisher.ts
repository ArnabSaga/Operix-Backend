import { Injectable, Logger } from '@nestjs/common';
import type {
  ChatMessageResponse,
  ChatReactionSummary,
} from '../connect.interface.js';
import type { SafeNotificationResponse } from '../../notification/notification.interface.js';
import { CONNECT_SERVER_EVENT } from './connect-realtime.constant.js';
import type {
  ConversationUpdatedEvent,
  MessageCreatedEvent,
  ReactionChangeAction,
  ReactionChangedEvent,
  ReadUpdatedEvent,
} from './connect-realtime.interface.js';
import { ConnectSocketRegistry } from './connect-socket.registry.js';

/**
 * Post-commit event publisher.
 *
 * Every method is called strictly after the database transaction that produced
 * the state has committed, so a rolled-back mutation can never emit an event.
 * Publishing is best-effort: a failure is logged and swallowed, because the
 * persisted row is authoritative and the client can always recover over REST.
 *
 * The publisher is transport-agnostic on purpose — a future notification or
 * multi-instance fan-out can reuse the same committed-state calls.
 */
@Injectable()
export class ConnectEventPublisher {
  private readonly logger = new Logger(ConnectEventPublisher.name);

  constructor(private readonly registry: ConnectSocketRegistry) {}

  publishMessageCreated(
    conversationPublicId: string,
    message: ChatMessageResponse,
  ): Promise<void> {
    if (!this.registry.isAttached()) {
      return Promise.resolve();
    }

    const payload: MessageCreatedEvent = {
      conversationId: conversationPublicId,
      message: {
        ...message,
        conversationId: conversationPublicId,
        // The author's `reactedByViewer` view is meaningless for the other
        // participants; a new message cannot have reactions yet.
        reactions: [],
      },
    };

    this.emit(
      conversationPublicId,
      CONNECT_SERVER_EVENT.MESSAGE_CREATED,
      payload,
    );

    return Promise.resolve();
  }

  async publishReadUpdated(
    conversationPublicId: string,
    readerUserId: string,
    position: { lastReadSequence: string; lastReadAt: string },
  ): Promise<void> {
    if (!this.registry.isAttached()) {
      return;
    }

    const publicId = await this.registry.resolvePublicId(readerUserId);

    if (!publicId) {
      return;
    }

    const payload: ReadUpdatedEvent = {
      conversationId: conversationPublicId,
      userId: publicId,
      lastReadSequence: position.lastReadSequence,
      lastReadAt: position.lastReadAt,
    };

    this.emit(conversationPublicId, CONNECT_SERVER_EVENT.READ_UPDATED, payload);
  }

  async publishReactionChanged(input: {
    conversationPublicId: string;
    messageId: string;
    actorUserId: string;
    emoji: string;
    action: ReactionChangeAction;
    reactions: readonly ChatReactionSummary[];
  }): Promise<void> {
    if (!this.registry.isAttached()) {
      return;
    }

    const actorId = await this.registry.resolvePublicId(input.actorUserId);

    if (!actorId) {
      return;
    }

    const payload: ReactionChangedEvent = {
      conversationId: input.conversationPublicId,
      messageId: input.messageId,
      actorId,
      emoji: input.emoji,
      action: input.action,
      reactions: input.reactions.map((reaction) => ({
        emoji: reaction.emoji,
        count: reaction.count,
      })),
    };

    this.emit(
      input.conversationPublicId,
      CONNECT_SERVER_EVENT.REACTION_CHANGED,
      payload,
    );
  }

  /**
   * CONNECT-N1 — delivers a committed notification to its intended receiver
   * only, over the receiver's private user room.
   *
   * It is never sent to a conversation room: a notification payload must not be
   * observable by other participants, let alone by an unrelated Super Admin.
   * The payload is exactly the authenticated REST notification shape.
   */
  publishNotificationCreated(
    userId: string,
    notification: SafeNotificationResponse,
  ): Promise<void> {
    if (!this.registry.isAttached()) {
      return Promise.resolve();
    }

    try {
      this.registry.emitToUser(
        userId,
        CONNECT_SERVER_EVENT.NOTIFICATION_CREATED,
        notification,
      );
    } catch (error) {
      this.logFailure(CONNECT_SERVER_EVENT.NOTIFICATION_CREATED, error);
    }

    return Promise.resolve();
  }

  /** Tells one user whether a conversation became available or was revoked. */
  publishConversationAccess(
    userId: string,
    conversationPublicId: string,
    available: boolean,
  ): Promise<void> {
    if (!this.registry.isAttached()) {
      return Promise.resolve();
    }

    const payload: ConversationUpdatedEvent = {
      conversationId: conversationPublicId,
      available,
    };

    try {
      this.registry.emitToUser(
        userId,
        CONNECT_SERVER_EVENT.CONVERSATION_UPDATED,
        payload,
      );
    } catch (error) {
      this.logFailure(CONNECT_SERVER_EVENT.CONVERSATION_UPDATED, error);
    }

    return Promise.resolve();
  }

  /** Broadcasts a non-sensitive descriptor change (channel rename). */
  publishConversationDescriptor(
    conversationPublicId: string,
    title?: string,
  ): void {
    if (!this.registry.isAttached()) {
      return;
    }

    const payload: ConversationUpdatedEvent = {
      conversationId: conversationPublicId,
      available: true,
      ...(title === undefined ? {} : { title }),
    };

    this.emit(
      conversationPublicId,
      CONNECT_SERVER_EVENT.CONVERSATION_UPDATED,
      payload,
    );
  }

  private emit(
    conversationPublicId: string,
    event: string,
    payload: unknown,
  ): void {
    try {
      this.registry.emitToConversation(conversationPublicId, event, payload);
    } catch (error) {
      this.logFailure(event, error);
    }
  }

  private logFailure(event: string, error: unknown): void {
    this.logger.warn(
      `Connect ${event} delivery failed: ${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
  }
}
