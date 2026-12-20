import { Injectable, Logger } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import type { Server, Socket } from 'socket.io';
import { PrismaService } from '../../../database/prisma.service.js';
import type { PresenceChangedEvent } from './connect-realtime.interface.js';
import { conversationRoom, userRoom } from './connect-realtime.constant.js';

export interface ConnectSocketState {
  socket: Socket;
  userId: string;
  publicId: string;
  headers: IncomingHttpHeaders;
  /** Conversation public ids this socket is authorized to receive. */
  subscriptions: Set<string>;
}

/**
 * The single in-memory registry of live sockets on this process.
 *
 * It exists so the gateway, the post-commit publisher and the revocation hooks
 * all observe the same connection state without depending on each other. It
 * holds no durable data: everything here is rebuildable by reconnecting.
 *
 * Distributed readiness is blocked by design — a second instance would have an
 * independent registry and would need a shared adapter/bus.
 */
@Injectable()
export class ConnectSocketRegistry {
  private readonly logger = new Logger(ConnectSocketRegistry.name);
  private server: Server | null = null;
  private readonly sockets = new Map<string, ConnectSocketState>();
  private readonly socketsByUser = new Map<string, Set<string>>();
  private readonly publicIdByUser = new Map<string, string>();
  /**
   * Rooms a user was last subscribed to. Kept after the last socket closes so
   * the OFFLINE transition can still be delivered to the remaining occupants of
   * those rooms.
   */
  private readonly lastRoomsByUser = new Map<string, Set<string>>();

  constructor(private readonly prisma: PrismaService) {}

  attachServer(server: unknown): void {
    // Nest injects the namespace-scoped server for a namespaced gateway; both
    // the namespace and the root server expose the `to(room).emit` surface used
    // here, so the registry stores a common broadcaster.
    this.server = server as Server;
  }

  detachServer(): void {
    this.server = null;
  }

  isAttached(): boolean {
    return this.server !== null;
  }

  register(state: ConnectSocketState): void {
    this.sockets.set(state.socket.id, state);

    const userSockets = this.socketsByUser.get(state.userId) ?? new Set();
    userSockets.add(state.socket.id);
    this.socketsByUser.set(state.userId, userSockets);
    this.publicIdByUser.set(state.userId, state.publicId);

    for (const conversationId of state.subscriptions) {
      this.trackRoom(state.userId, conversationRoom(conversationId));
    }
  }

  unregister(socketId: string): ConnectSocketState | null {
    const state = this.sockets.get(socketId);

    if (!state) {
      return null;
    }

    this.sockets.delete(socketId);
    const userSockets = this.socketsByUser.get(state.userId);

    if (userSockets) {
      userSockets.delete(socketId);

      if (userSockets.size === 0) {
        this.socketsByUser.delete(state.userId);
      }
    }

    return state;
  }

  countConnections(userId: string): number {
    return this.socketsByUser.get(userId)?.size ?? 0;
  }

  socketsForUser(userId: string): ConnectSocketState[] {
    const ids = this.socketsByUser.get(userId);

    if (!ids) {
      return [];
    }

    return [...ids]
      .map((id) => this.sockets.get(id))
      .filter((state): state is ConnectSocketState => state !== undefined);
  }

  stateFor(socketId: string): ConnectSocketState | null {
    return this.sockets.get(socketId) ?? null;
  }

  userIds(): string[] {
    return [...this.socketsByUser.keys()];
  }

  addSubscription(socketId: string, conversationPublicId: string): void {
    const state = this.sockets.get(socketId);

    if (!state) {
      return;
    }

    state.subscriptions.add(conversationPublicId);
    this.trackRoom(state.userId, conversationRoom(conversationPublicId));
  }

  removeSubscription(socketId: string, conversationPublicId: string): boolean {
    const state = this.sockets.get(socketId);

    if (!state) {
      return false;
    }

    return state.subscriptions.delete(conversationPublicId);
  }

  /** Conversation rooms a user currently (or most recently) occupied. */
  roomsOfUser(userId: string): Set<string> {
    const rooms = new Set<string>(this.lastRoomsByUser.get(userId) ?? []);

    for (const state of this.socketsForUser(userId)) {
      for (const conversationId of state.subscriptions) {
        rooms.add(conversationRoom(conversationId));
      }
    }

    return rooms;
  }

  forgetUserRooms(userId: string): void {
    this.lastRoomsByUser.delete(userId);
  }

  async resolvePublicId(userId: string): Promise<string | null> {
    const cached = this.publicIdByUser.get(userId);

    if (cached) {
      return cached;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { publicId: true },
    });

    if (!user) {
      return null;
    }

    this.publicIdByUser.set(userId, user.publicId);
    return user.publicId;
  }

  emitToConversation(
    conversationPublicId: string,
    event: string,
    payload: unknown,
  ): void {
    this.emitToRoom(conversationRoom(conversationPublicId), event, payload);
  }

  emitToUser(userId: string, event: string, payload: unknown): void {
    this.emitToRoom(userRoom(userId), event, payload);
  }

  /** Emits to the rooms a user shares with others, never to a user room. */
  async broadcastPresence(
    userId: string,
    status: PresenceChangedEvent['status'],
    rooms: ReadonlySet<string>,
  ): Promise<void> {
    const publicId = await this.resolvePublicId(userId);

    if (!publicId || rooms.size === 0) {
      return;
    }

    const payload: PresenceChangedEvent = { userId: publicId, status };

    for (const room of rooms) {
      this.emitToRoom(room, 'presence:changed', payload);
    }
  }

  private emitToRoom(room: string, event: string, payload: unknown): void {
    if (!this.server) {
      return;
    }

    try {
      this.server.to(room).emit(event, payload);
    } catch (error) {
      // A failed broadcast must never invalidate a committed mutation.
      this.logger.warn(
        `Connect real-time emit failed for ${event}: ${errorName(error)}`,
      );
    }
  }

  private trackRoom(userId: string, room: string): void {
    const rooms = this.lastRoomsByUser.get(userId) ?? new Set<string>();
    rooms.add(room);
    this.lastRoomsByUser.set(userId, rooms);
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
