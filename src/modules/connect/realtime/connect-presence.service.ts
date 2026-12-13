import { Inject, Injectable, Logger } from '@nestjs/common';
import { ChatPresenceVisibility } from '../../../../generated/prisma/enums.js';
import { PrismaService } from '../../../database/prisma.service.js';
import type { ConnectPresenceStatus } from './connect-realtime.interface.js';
import {
  CONNECT_REALTIME_OPTIONS,
  type ConnectRealtimeOptions,
} from './connect-realtime.options.js';
import { ConnectSocketRegistry } from './connect-socket.registry.js';

interface PresenceEntry {
  /** socketId -> last authenticated activity timestamp (epoch ms). */
  connections: Map<string, number>;
  status: ConnectPresenceStatus;
  /** When the last connection closed, until the grace period elapses. */
  emptySince: number | null;
}

/**
 * Ephemeral presence state machine.
 *
 * ONLINE  — at least one connection was active within `presenceAwayAfterMs`.
 * AWAY    — connections exist but every one of them is idle past that bound.
 * OFFLINE — no connection remains after `presenceOfflineGraceMs`.
 *
 * Multi-tab/multi-device fall out of the per-user connection map: one active
 * device keeps the user ONLINE, and closing one tab cannot mark the user
 * OFFLINE while another connection is registered.
 *
 * A socket disconnect is not a logout: the account stays authenticated. Only
 * the *last* connection schedules OFFLINE, and a reconnect inside the grace
 * window cancels it.
 */
@Injectable()
export class ConnectPresenceService {
  private readonly logger = new Logger(ConnectPresenceService.name);
  private readonly entries = new Map<string, PresenceEntry>();

  constructor(
    private readonly registry: ConnectSocketRegistry,
    private readonly prisma: PrismaService,
    @Inject(CONNECT_REALTIME_OPTIONS)
    private readonly options: ConnectRealtimeOptions,
  ) {}

  async onConnected(
    userId: string,
    socketId: string,
    now: number = Date.now(),
  ): Promise<ConnectPresenceStatus> {
    const entry = this.entries.get(userId) ?? {
      connections: new Map<string, number>(),
      status: 'OFFLINE' as ConnectPresenceStatus,
      emptySince: null,
    };

    entry.connections.set(socketId, now);
    entry.emptySince = null;
    this.entries.set(userId, entry);

    if (entry.status !== 'ONLINE') {
      await this.transition(userId, entry, 'ONLINE');
    }

    return entry.status;
  }

  async onActivity(
    userId: string,
    socketId: string,
    now: number = Date.now(),
  ): Promise<ConnectPresenceStatus> {
    const entry = this.entries.get(userId);

    if (!entry?.connections.has(socketId)) {
      return entry?.status ?? 'OFFLINE';
    }

    entry.connections.set(socketId, now);

    if (entry.status !== 'ONLINE') {
      await this.transition(userId, entry, 'ONLINE');
    }

    return entry.status;
  }

  async onDisconnected(
    userId: string,
    socketId: string,
    now: number = Date.now(),
  ): Promise<void> {
    const entry = this.entries.get(userId);

    if (!entry) {
      return;
    }

    entry.connections.delete(socketId);

    if (entry.connections.size === 0) {
      // Keep the last status until the grace period elapses so a quick reload
      // does not flap ONLINE → OFFLINE → ONLINE.
      entry.emptySince = now;
      return;
    }

    if (entry.status === 'AWAY' && this.hasActiveConnection(entry, now)) {
      await this.transition(userId, entry, 'ONLINE');
    }
  }

  statusOf(userId: string): ConnectPresenceStatus {
    return this.entries.get(userId)?.status ?? 'OFFLINE';
  }

  /** Number of live connections for a user. Never exposed to any client. */
  connectionCount(userId: string): number {
    return this.entries.get(userId)?.connections.size ?? 0;
  }

  async sweep(now: number = Date.now()): Promise<void> {
    for (const [userId, entry] of [...this.entries.entries()]) {
      if (entry.connections.size === 0) {
        if (
          entry.emptySince !== null &&
          now - entry.emptySince >= this.options.presenceOfflineGraceMs
        ) {
          await this.transition(userId, entry, 'OFFLINE');
          this.entries.delete(userId);
          this.registry.forgetUserRooms(userId);
        }

        continue;
      }

      const desired: ConnectPresenceStatus = this.hasActiveConnection(
        entry,
        now,
      )
        ? 'ONLINE'
        : 'AWAY';

      if (desired !== entry.status) {
        await this.transition(userId, entry, desired);
      }
    }
  }

  private hasActiveConnection(entry: PresenceEntry, now: number): boolean {
    for (const lastActivityAt of entry.connections.values()) {
      if (now - lastActivityAt < this.options.presenceAwayAfterMs) {
        return true;
      }
    }

    return false;
  }

  private async transition(
    userId: string,
    entry: PresenceEntry,
    next: ConnectPresenceStatus,
  ): Promise<void> {
    if (entry.status === next) {
      return;
    }

    entry.status = next;

    try {
      if (await this.isVisibleToOthers(userId)) {
        await this.registry.broadcastPresence(
          userId,
          next,
          this.registry.roomsOfUser(userId),
        );
      }
    } catch (error) {
      this.logger.warn(
        `Connect presence broadcast failed: ${errorName(error)}`,
      );
    }

    if (next === 'OFFLINE') {
      await this.persistLastSeen(userId);
    }
  }

  private async isVisibleToOthers(userId: string): Promise<boolean> {
    const presence = await this.prisma.chatPresence.findUnique({
      where: { userId },
      select: { visibility: true },
    });

    return presence?.visibility !== ChatPresenceVisibility.NOBODY;
  }

  /**
   * `lastSeenAt` is written only when the user actually goes OFFLINE, never on
   * a heartbeat. A failed write must not break presence handling.
   */
  private async persistLastSeen(userId: string): Promise<void> {
    try {
      await this.prisma.chatPresence.upsert({
        where: { userId },
        create: { userId, lastSeenAt: new Date() },
        update: { lastSeenAt: new Date() },
        select: { userId: true },
      });
    } catch (error) {
      this.logger.warn(`Connect lastSeenAt write failed: ${errorName(error)}`);
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
