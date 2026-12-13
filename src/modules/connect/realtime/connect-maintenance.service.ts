import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  CONNECT_RATE_WINDOW_MS,
  CONNECT_SERVER_EVENT,
} from './connect-realtime.constant.js';
import type { TypingChangedEvent } from './connect-realtime.interface.js';
import {
  CONNECT_REALTIME_OPTIONS,
  type ConnectRealtimeOptions,
} from './connect-realtime.options.js';
import { ConnectPresenceService } from './connect-presence.service.js';
import { ConnectRateLimiter } from './connect-rate-limiter.service.js';
import { ConnectSocketRegistry } from './connect-socket.registry.js';
import { ConnectSubscriptionService } from './connect-subscription.service.js';
import {
  ConnectTypingService,
  type TypingStop,
} from './connect-typing.service.js';
import { ConnectWsAuthService } from './connect-ws-auth.service.js';

/**
 * Periodic backstop for the paths that cannot push into this process.
 *
 * - expires idle typing indicators,
 * - demotes idle users ONLINE → AWAY and empty ones → OFFLINE,
 * - revalidates every live socket's session and account status,
 * - bounds the in-memory rate-limit map.
 *
 * A suspended account or a deleted session is therefore closed within one
 * revalidation interval even if the mutation happened in another process.
 */
@Injectable()
export class ConnectMaintenanceService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ConnectMaintenanceService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastRevalidationAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly registry: ConnectSocketRegistry,
    private readonly presence: ConnectPresenceService,
    private readonly typing: ConnectTypingService,
    private readonly wsAuth: ConnectWsAuthService,
    private readonly subscriptions: ConnectSubscriptionService,
    private readonly limiter: ConnectRateLimiter,
    @Inject(CONNECT_REALTIME_OPTIONS)
    private readonly options: ConnectRealtimeOptions,
  ) {}

  onModuleInit(): void {
    if (this.options.maintenanceIntervalMs <= 0) {
      return;
    }

    this.timer = setInterval(() => {
      void this.runMaintenance();
    }, this.options.maintenanceIntervalMs);
    // Never keep the Node process (or a Jest worker) alive for a timer.
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runMaintenance(now: number = Date.now()): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;

    try {
      await this.presence.sweep(now);

      for (const stop of this.typing.sweep(now)) {
        await this.emitTypingStop(stop);
      }

      this.limiter.prune(CONNECT_RATE_WINDOW_MS, now);

      if (
        now - this.lastRevalidationAt >=
        this.options.sessionRevalidationIntervalMs
      ) {
        this.lastRevalidationAt = now;
        await this.revalidateSessions();
      }
    } catch (error) {
      this.logger.warn(
        `Connect maintenance cycle failed: ${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * Re-reads the Better Auth session and account status for every connected
   * user and disconnects the ones that are no longer valid. Returns the
   * revoked internal user ids so a test can assert the exact outcome.
   */
  async revalidateSessions(): Promise<string[]> {
    const revoked: string[] = [];

    for (const userId of this.registry.userIds()) {
      const state = this.registry.socketsForUser(userId)[0];

      if (!state) {
        continue;
      }

      let identity: Awaited<ReturnType<ConnectWsAuthService['revalidate']>>;

      try {
        identity = await this.wsAuth.revalidate(state.headers);
      } catch (error) {
        // A transient database failure must not disconnect every user.
        this.logger.warn(
          `Connect session revalidation failed: ${
            error instanceof Error ? error.name : 'UnknownError'
          }`,
        );
        continue;
      }

      if (!identity) {
        await this.subscriptions.revokeUser(userId);
        revoked.push(userId);
      }
    }

    return revoked;
  }

  private async emitTypingStop(stop: TypingStop): Promise<void> {
    const publicId = await this.registry.resolvePublicId(stop.userId);

    if (!publicId) {
      return;
    }

    this.registry.emitToConversation(
      stop.conversationId,
      CONNECT_SERVER_EVENT.TYPING_CHANGED,
      {
        conversationId: stop.conversationId,
        userId: publicId,
        typing: false,
      } satisfies TypingChangedEvent,
    );
  }
}
