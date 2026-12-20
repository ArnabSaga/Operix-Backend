import { Inject, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { ChatMessageService } from '../chat-message.service.js';
import { ChatReadPositionService } from '../chat-read-position.service.js';
import { CONNECT_ERROR_CODE } from '../connect.constant.js';
import type { OperixViewer } from '../../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import {
  CONNECT_CLIENT_EVENT,
  CONNECT_HANDSHAKE_ERROR,
  CONNECT_RATE_WINDOW_MS,
  CONNECT_SERVER_EVENT,
  CONNECT_WS_NAMESPACE,
  conversationRoom,
  userRoom,
} from './connect-realtime.constant.js';
import type {
  ConnectAck,
  ConnectReadyEvent,
  MarkReadAck,
  PresenceAck,
  SendMessageAck,
  SubscribeAck,
  TypingAck,
  TypingChangedEvent,
  UnsubscribeAck,
} from './connect-realtime.interface.js';
import {
  CONNECT_REALTIME_OPTIONS,
  type ConnectRealtimeOptions,
} from './connect-realtime.options.js';
import { ConnectPresenceService } from './connect-presence.service.js';
import { ConnectRateLimiter } from './connect-rate-limiter.service.js';
import { ConnectSocketRegistry } from './connect-socket.registry.js';
import type { ConnectSocketState } from './connect-socket.registry.js';
import { ConnectSubscriptionService } from './connect-subscription.service.js';
import { ConnectTypingService } from './connect-typing.service.js';
import { ConnectWsAuthService } from './connect-ws-auth.service.js';
import { isExpectedError, toErrorAck } from './connect-ws-ack.js';
import {
  parseConversationRef,
  parseEmptyPayload,
  parseMarkRead,
  parseSendMessage,
} from './connect-ws-payload.js';

/**
 * CONNECT-B3 — authenticated real-time gateway.
 *
 * Transport is a single-instance Socket.IO namespace. Distributed fan-out
 * (another Node instance, a serverless platform, a Redis adapter) is explicitly
 * NOT implemented and is blocked on a hosting decision; see the handoff.
 *
 * Security posture:
 * - the handshake authenticates the existing Better Auth session cookie and
 *   requires an ACTIVE account,
 * - the Origin allowlist is enforced before the upgrade by the HTTP adapter,
 * - every event re-resolves the viewer from the database, and the application's
 *   global auth guard independently revalidates the session per event,
 * - a socket only joins a room after the same access gate REST uses succeeds,
 * - eviction and periodic revalidation stop delivery after revocation,
 * - payloads are whitelisted, so no client can assert an actor identity.
 */
@WebSocketGateway({ namespace: CONNECT_WS_NAMESPACE })
export class ConnectGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(ConnectGateway.name);

  @WebSocketServer()
  private readonly server!: Namespace;

  constructor(
    private readonly registry: ConnectSocketRegistry,
    private readonly auth: ConnectWsAuthService,
    private readonly presence: ConnectPresenceService,
    private readonly typing: ConnectTypingService,
    private readonly subscriptions: ConnectSubscriptionService,
    private readonly messages: ChatMessageService,
    private readonly readPositions: ChatReadPositionService,
    private readonly limiter: ConnectRateLimiter,
    @Inject(CONNECT_REALTIME_OPTIONS)
    private readonly options: ConnectRealtimeOptions,
  ) {}

  afterInit(): void {
    this.registry.attachServer(this.server);
  }

  async handleConnection(client: Socket): Promise<void> {
    let identity: Awaited<ReturnType<ConnectWsAuthService['authenticate']>>;

    try {
      identity = await this.auth.authenticate(client.handshake.headers);
    } catch (error) {
      this.logger.warn(
        `Connect handshake failed: ${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
      client.disconnect(true);
      return;
    }

    if (!identity.ok) {
      this.logHandshakeRejection(identity.reason);
      client.disconnect(true);
      return;
    }

    if (
      this.registry.countConnections(identity.identity.userId) >=
      this.options.maxConnectionsPerUser
    ) {
      this.logHandshakeRejection(CONNECT_HANDSHAKE_ERROR.CONNECTION_LIMIT);
      client.disconnect(true);
      return;
    }

    const state = {
      socket: client,
      userId: identity.identity.userId,
      publicId: identity.identity.publicId,
      headers: client.handshake.headers,
      subscriptions: new Set<string>(),
    };

    this.registry.register(state);

    try {
      await client.join(userRoom(identity.identity.userId));
    } catch (error) {
      this.registry.unregister(client.id);
      this.logger.warn(
        `Connect room join failed: ${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
      client.disconnect(true);
      return;
    }

    await this.presence.onConnected(identity.identity.userId, client.id);

    const ready: ConnectReadyEvent = {
      user: {
        id: identity.identity.publicId,
        role: identity.identity.role,
        status: identity.identity.status,
      },
      presence: this.presence.statusOf(identity.identity.userId),
      heartbeatIntervalMs: Math.max(
        5_000,
        Math.floor(this.options.presenceAwayAfterMs / 3),
      ),
      typingTimeoutMs: this.options.typingTtlMs,
    };

    client.emit(CONNECT_SERVER_EVENT.READY, ready);
  }

  handleDisconnect(client: Socket): void {
    const state = this.registry.unregister(client.id);

    if (!state) {
      return;
    }

    for (const stop of this.typing.removeSocket(client.id)) {
      this.registry.emitToConversation(
        stop.conversationId,
        CONNECT_SERVER_EVENT.TYPING_CHANGED,
        {
          conversationId: stop.conversationId,
          userId: state.publicId,
          typing: false,
        } satisfies TypingChangedEvent,
      );
    }

    void this.presence.onDisconnected(state.userId, client.id);
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.SUBSCRIBE)
  subscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<ConnectAck<SubscribeAck>> {
    return this.authorized(client, async (viewer) => {
      const limited = this.limit(
        client,
        'subscribe',
        this.options.subscribeRateLimit,
      );

      if (limited) {
        throw limited;
      }

      return this.subscriptions.subscribe(
        client,
        viewer,
        parseConversationRef(payload).conversationId,
      );
    });
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.UNSUBSCRIBE)
  unsubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): ConnectAck<UnsubscribeAck> {
    const state = this.registry.stateFor(client.id);

    if (!state) {
      return toErrorAck(unauthorizedConnection());
    }

    let conversationId: string;

    try {
      conversationId = parseConversationRef(payload).conversationId;
    } catch (error) {
      return toErrorAck(error);
    }

    this.subscriptions.unsubscribe(client, conversationId);

    return { ok: true, conversationId };
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.MESSAGE_SEND)
  sendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<ConnectAck<SendMessageAck>> {
    return this.authorized(client, async (viewer) => {
      const limited = this.limit(
        client,
        'message',
        this.options.messageRateLimit,
      );

      if (limited) {
        throw limited;
      }

      const input = parseSendMessage(payload);
      const result = await this.messages.sendMessage(
        viewer,
        input.conversationId,
        {
          body: input.body,
          clientMessageId: input.clientMessageId,
        },
      );

      return {
        conversation: { id: input.conversationId },
        message: result.message,
        created: result.created,
      };
    });
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.MESSAGE_READ)
  markRead(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<ConnectAck<MarkReadAck>> {
    return this.authorized(client, async (viewer) => {
      const input = parseMarkRead(payload);
      const result = await this.readPositions.markRead(
        viewer,
        input.conversationId,
        { sequence: input.sequence },
      );

      return {
        conversationId: input.conversationId,
        lastReadSequence: result.lastReadSequence,
        lastReadAt: result.lastReadAt,
        unreadCount: result.unreadCount,
      };
    });
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.TYPING_START)
  typingStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<ConnectAck<TypingAck>> {
    return this.setTyping(client, payload, true);
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.TYPING_STOP)
  typingStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<ConnectAck<TypingAck>> {
    return this.setTyping(client, payload, false);
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.PRESENCE_HEARTBEAT)
  heartbeat(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<ConnectAck<PresenceAck>> {
    return this.touchPresence(client, payload);
  }

  @SubscribeMessage(CONNECT_CLIENT_EVENT.PRESENCE_ACTIVITY)
  activity(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<ConnectAck<PresenceAck>> {
    return this.touchPresence(client, payload);
  }

  private setTyping(
    client: Socket,
    payload: unknown,
    typing: boolean,
  ): Promise<ConnectAck<TypingAck>> {
    return this.authorized(client, (_viewer, state) => {
      const limited = this.limit(
        client,
        'typing',
        this.options.typingRateLimit,
      );

      if (limited) {
        throw limited;
      }

      const { conversationId } = parseConversationRef(payload);

      if (!this.subscriptions.isSubscribed(client.id, conversationId)) {
        throw new AppException(
          403,
          CONNECT_ERROR_CODE.REALTIME_NOT_SUBSCRIBED,
          'Subscribe to the conversation before publishing typing state.',
        );
      }

      const changed = typing
        ? this.typing.start(conversationId, state.userId, client.id)
        : this.typing.stop(conversationId, state.userId, client.id);

      if (changed) {
        client
          .to(conversationRoom(conversationId))
          .emit(CONNECT_SERVER_EVENT.TYPING_CHANGED, {
            conversationId,
            userId: state.publicId,
            typing,
          } satisfies TypingChangedEvent);
      }

      return { conversationId, typing };
    });
  }

  private touchPresence(
    client: Socket,
    payload: unknown,
  ): Promise<ConnectAck<PresenceAck>> {
    return this.authorized(client, async (_viewer, state) => {
      const limited = this.limit(
        client,
        'presence',
        this.options.typingRateLimit,
      );

      if (limited) {
        throw limited;
      }

      parseEmptyPayload(payload);
      const status = await this.presence.onActivity(state.userId, client.id);

      return { status, serverTime: new Date().toISOString() };
    });
  }

  /**
   * Common event envelope: the socket must still be registered, the account must
   * still be ACTIVE, and an expired/revoked account is disconnected on the spot.
   */
  private async authorized<T extends object>(
    client: Socket,
    action: (viewer: OperixViewer, state: ConnectSocketState) => T | Promise<T>,
  ): Promise<ConnectAck<T>> {
    const state = this.registry.stateFor(client.id);

    if (!state) {
      return toErrorAck(unauthorizedConnection());
    }

    try {
      const viewer = await this.auth.resolveActiveViewer(state.userId);
      return { ok: true, ...(await action(viewer, state)) };
    } catch (error) {
      if (
        error instanceof AppException &&
        errorCodeOf(error) === CONNECT_ERROR_CODE.REALTIME_UNAUTHORIZED
      ) {
        // The account stopped being ACTIVE between events: stop delivery now.
        await this.subscriptions.revokeUser(state.userId);
      }

      if (!isExpectedError(error)) {
        this.logger.warn(
          `Connect event failed: ${
            error instanceof Error ? error.name : 'UnknownError'
          }`,
        );
      }

      return toErrorAck(error);
    }
  }

  private limit(
    client: Socket,
    action: string,
    limitPerMinute: number,
  ): AppException | null {
    const state = this.registry.stateFor(client.id);

    if (!state) {
      return unauthorizedConnection();
    }

    const decision = this.limiter.consume(
      `${action}:${state.userId}`,
      limitPerMinute,
      CONNECT_RATE_WINDOW_MS,
    );

    if (decision.allowed) {
      return null;
    }

    return new AppException(
      429,
      APP_ERROR_CODE.RATE_LIMITED,
      'Too many real-time events.',
      {
        retryAfter: decision.retryAfter,
      },
    );
  }

  private logHandshakeRejection(reason: string): void {
    this.logger.debug(`Connect handshake rejected: ${reason}`);
  }
}

function errorCodeOf(error: AppException): string | null {
  const response = error.getResponse();

  if (typeof response === 'object' && response !== null && 'code' in response) {
    const code = (response as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }

  return null;
}

function unauthorizedConnection(): AppException {
  return new AppException(
    401,
    CONNECT_ERROR_CODE.REALTIME_NOT_SUBSCRIBED,
    'This connection is no longer authorized.',
  );
}
