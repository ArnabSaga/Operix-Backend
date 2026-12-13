import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Socket } from 'socket.io';
import { PrismaService } from '../../../database/prisma.service.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import { ChatAccessService } from '../chat-access.service.js';
import { CONNECT_ERROR_CODE } from '../connect.constant.js';
import {
  CONNECT_SERVER_EVENT,
  conversationRoom,
} from './connect-realtime.constant.js';
import type {
  ConversationUpdatedEvent,
  TypingChangedEvent,
} from './connect-realtime.interface.js';
import {
  CONNECT_REALTIME_OPTIONS,
  type ConnectRealtimeOptions,
} from './connect-realtime.options.js';
import { ConnectSocketRegistry } from './connect-socket.registry.js';
import { ConnectTypingService } from './connect-typing.service.js';

export interface SubscriptionAck {
  conversationId: string;
  sequenceCounter: string;
}

/**
 * Authorized room membership.
 *
 * A client never names a Socket.IO room. It names a public conversation id, and
 * this service runs the same `ChatAccessService` gate as REST before joining
 * `conversation:<publicId>`. A denial is the same privacy-safe 404 as REST, so a
 * socket cannot probe for private conversations either.
 *
 * The same service owns eviction, so subscription and revocation can never use
 * different room bookkeeping.
 */
@Injectable()
export class ConnectSubscriptionService {
  private readonly logger = new Logger(ConnectSubscriptionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly registry: ConnectSocketRegistry,
    private readonly typing: ConnectTypingService,
    @Inject(CONNECT_REALTIME_OPTIONS)
    private readonly options: ConnectRealtimeOptions,
  ) {}

  async subscribe(
    socket: Socket,
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<SubscriptionAck> {
    const state = this.registry.stateFor(socket.id);

    if (!state) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        CONNECT_ERROR_CODE.REALTIME_NOT_SUBSCRIBED,
        'This connection is no longer authorized.',
      );
    }

    if (
      !state.subscriptions.has(conversationPublicId) &&
      state.subscriptions.size >= this.options.maxSubscriptionsPerSocket
    ) {
      throw new AppException(
        HttpStatus.TOO_MANY_REQUESTS,
        CONNECT_ERROR_CODE.REALTIME_SUBSCRIPTION_LIMIT,
        'The maximum number of conversation subscriptions is already open.',
      );
    }

    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );

    await socket.join(conversationRoom(conversationPublicId));
    this.registry.addSubscription(socket.id, conversationPublicId);

    return {
      conversationId: conversationPublicId,
      sequenceCounter: conversation.sequenceCounter.toString(),
    };
  }

  unsubscribe(socket: Socket, conversationPublicId: string): boolean {
    const existed = this.registry.removeSubscription(
      socket.id,
      conversationPublicId,
    );

    if (existed) {
      void socket.leave(conversationRoom(conversationPublicId));
    }

    return existed;
  }

  isSubscribed(socketId: string, conversationPublicId: string): boolean {
    return (
      this.registry
        .stateFor(socketId)
        ?.subscriptions.has(conversationPublicId) ?? false
    );
  }

  /**
   * Removes one user from one conversation room after membership changed.
   * Historical rows are preserved; only live delivery stops.
   */
  evictFromConversation(
    userId: string,
    conversationPublicId: string,
  ): Promise<void> {
    const states = this.registry
      .socketsForUser(userId)
      .filter((state) => state.subscriptions.has(conversationPublicId));

    if (states.length === 0) {
      return Promise.resolve();
    }

    const publicId = states[0]?.publicId ?? '';

    this.safeEmit(() =>
      this.registry.emitToUser(
        userId,
        CONNECT_SERVER_EVENT.CONVERSATION_UPDATED,
        {
          conversationId: conversationPublicId,
          available: false,
        } satisfies ConversationUpdatedEvent,
      ),
    );

    if (this.typing.stopAll(conversationPublicId, userId) && publicId) {
      this.safeEmit(() =>
        this.registry.emitToConversation(
          conversationPublicId,
          CONNECT_SERVER_EVENT.TYPING_CHANGED,
          {
            conversationId: conversationPublicId,
            userId: publicId,
            typing: false,
          } satisfies TypingChangedEvent,
        ),
      );
    }

    for (const state of states) {
      this.registry.removeSubscription(state.socket.id, conversationPublicId);
      void state.socket.leave(conversationRoom(conversationPublicId));
    }

    return Promise.resolve();
  }

  /** Evicts every channel subscription a user holds inside one Team. */
  async revokeTeamChannels(userId: string, teamId: string): Promise<string[]> {
    const subscribed = new Set<string>();

    for (const state of this.registry.socketsForUser(userId)) {
      for (const conversationId of state.subscriptions) {
        subscribed.add(conversationId);
      }
    }

    if (subscribed.size === 0) {
      return [];
    }

    const channels = await this.prisma.chatChannel.findMany({
      where: {
        teamId,
        conversation: { publicId: { in: [...subscribed] } },
      },
      select: { conversation: { select: { publicId: true } } },
    });

    const revoked: string[] = [];

    for (const channel of channels) {
      const conversationId = channel.conversation.publicId;
      await this.evictFromConversation(userId, conversationId);
      revoked.push(conversationId);
    }

    return revoked;
  }

  /**
   * Hard revocation: stop delivery, then close every connection of the user.
   * The client is told which conversations became unavailable first.
   */
  revokeUser(userId: string): Promise<number> {
    const states = this.registry.socketsForUser(userId);

    if (states.length === 0) {
      return Promise.resolve(0);
    }

    const conversations = new Set<string>();

    for (const state of states) {
      for (const conversationId of state.subscriptions) {
        conversations.add(conversationId);
      }
    }

    for (const conversationId of conversations) {
      this.safeEmit(() =>
        this.registry.emitToUser(
          userId,
          CONNECT_SERVER_EVENT.CONVERSATION_UPDATED,
          {
            conversationId,
            available: false,
          } satisfies ConversationUpdatedEvent,
        ),
      );
    }

    for (const state of states) {
      for (const conversationId of state.subscriptions) {
        if (
          this.typing.stopAll(conversationId, userId) &&
          state.publicId.length > 0
        ) {
          this.safeEmit(() =>
            this.registry.emitToConversation(
              conversationId,
              CONNECT_SERVER_EVENT.TYPING_CHANGED,
              {
                conversationId,
                userId: state.publicId,
                typing: false,
              } satisfies TypingChangedEvent,
            ),
          );
        }
      }

      state.subscriptions.clear();
      state.socket.disconnect(true);
    }

    return Promise.resolve(states.length);
  }
  private safeEmit(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.logger.warn(
        `Connect revocation emit failed: ${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }
}
