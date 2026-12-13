import { Inject, Injectable } from '@nestjs/common';
import {
  CONNECT_REALTIME_OPTIONS,
  type ConnectRealtimeOptions,
} from './connect-realtime.options.js';

export interface TypingStop {
  conversationId: string;
  userId: string;
}

/**
 * Ephemeral typing indicator state.
 *
 * Nothing here is persisted. State is tracked per (conversation, user, socket)
 * so multiple tabs behave correctly: a second tab starting typing does not
 * re-announce, and one tab stopping does not clear the indicator while another
 * tab is still typing. Expiry is a timestamp; entries are dropped on sweep, on
 * stop, and on disconnect.
 */
@Injectable()
export class ConnectTypingService {
  private readonly conversations = new Map<
    string,
    Map<string, Map<string, number>>
  >();

  constructor(
    @Inject(CONNECT_REALTIME_OPTIONS)
    private readonly options: ConnectRealtimeOptions,
  ) {}

  /** Returns true when this is the first live typing socket for the user. */
  start(
    conversationPublicId: string,
    userId: string,
    socketId: string,
    now: number = Date.now(),
  ): boolean {
    const users = this.usersOf(conversationPublicId);
    const sockets = this.prune(users.get(userId), now);
    const wasEmpty = sockets.size === 0;

    sockets.set(socketId, now + this.options.typingTtlMs);
    users.set(userId, sockets);
    this.conversations.set(conversationPublicId, users);

    return wasEmpty;
  }

  /** Returns true when the last live typing socket for the user stopped. */
  stop(
    conversationPublicId: string,
    userId: string,
    socketId: string,
    now: number = Date.now(),
  ): boolean {
    const users = this.conversations.get(conversationPublicId);
    const sockets = this.prune(users?.get(userId), now);

    if (!sockets.delete(socketId)) {
      return false;
    }

    if (sockets.size > 0) {
      users?.set(userId, sockets);
      return false;
    }

    users?.delete(userId);

    if (users?.size === 0) {
      this.conversations.delete(conversationPublicId);
    }

    return true;
  }

  /** Drops every entry for a closed socket; returns stopped indicators. */
  removeSocket(socketId: string, now: number = Date.now()): TypingStop[] {
    const stopped: TypingStop[] = [];

    for (const [conversationId, users] of [...this.conversations.entries()]) {
      for (const [userId, sockets] of [...users.entries()]) {
        const live = this.prune(sockets, now);

        if (!live.has(socketId)) {
          continue;
        }

        live.delete(socketId);

        if (live.size === 0) {
          users.delete(userId);
          stopped.push({ conversationId, userId });
        } else {
          users.set(userId, live);
        }
      }

      if (users.size === 0) {
        this.conversations.delete(conversationId);
      }
    }

    return stopped;
  }

  /** Expires stale indicators; returns the ones that timed out. */
  sweep(now: number = Date.now()): TypingStop[] {
    const stopped: TypingStop[] = [];

    for (const [conversationId, users] of [...this.conversations.entries()]) {
      for (const [userId, sockets] of [...users.entries()]) {
        const live = this.prune(sockets, now);

        if (live.size === 0) {
          users.delete(userId);
          stopped.push({ conversationId, userId });
        } else {
          users.set(userId, live);
        }
      }

      if (users.size === 0) {
        this.conversations.delete(conversationId);
      }
    }

    return stopped;
  }

  isTyping(
    conversationPublicId: string,
    userId: string,
    now: number = Date.now(),
  ): boolean {
    const sockets = this.conversations.get(conversationPublicId)?.get(userId);

    return this.prune(sockets, now).size > 0;
  }

  /** Clears one user's indicator in one conversation (membership revoked). */
  stopAll(conversationPublicId: string, userId: string): boolean {
    const users = this.conversations.get(conversationPublicId);

    if (!users?.delete(userId)) {
      return false;
    }

    if (users.size === 0) {
      this.conversations.delete(conversationPublicId);
    }

    return true;
  }

  private usersOf(
    conversationPublicId: string,
  ): Map<string, Map<string, number>> {
    return (
      this.conversations.get(conversationPublicId) ??
      new Map<string, Map<string, number>>()
    );
  }

  private prune(
    sockets: Map<string, number> | undefined,
    now: number,
  ): Map<string, number> {
    const live = new Map<string, number>();

    if (!sockets) {
      return live;
    }

    for (const [socketId, expiresAt] of sockets) {
      if (expiresAt > now) {
        live.set(socketId, expiresAt);
      }
    }

    return live;
  }
}
