import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import type { ChatPresenceResponse } from './connect.interface.js';
import type { UpdatePresenceDto } from './dto/update-presence.dto.js';

/**
 * Durable presence preference only.
 *
 * `chat_presence` stores a visibility preference and the last recorded
 * `lastSeenAt`. CONNECT-B2 does not write `lastSeenAt`: there is no heartbeat
 * and no ONLINE/AWAY/OFFLINE simulation. CONNECT-B3 owns live presence and must
 * not persist a row per heartbeat.
 */
@Injectable()
export class ChatPresenceService {
  constructor(private readonly prisma: PrismaService) {}

  async getPresence(viewer: OperixViewer): Promise<ChatPresenceResponse> {
    const presence = await this.prisma.chatPresence.findUnique({
      where: { userId: viewer.userId },
      select: { visibility: true, lastSeenAt: true },
    });

    return {
      visibility: presence?.visibility ?? 'EVERYONE',
      lastSeenAt: presence?.lastSeenAt?.toISOString() ?? null,
    };
  }

  async updatePresence(
    viewer: OperixViewer,
    dto: UpdatePresenceDto,
  ): Promise<ChatPresenceResponse> {
    const presence = await this.prisma.chatPresence.upsert({
      where: { userId: viewer.userId },
      create: { userId: viewer.userId, visibility: dto.visibility },
      update: { visibility: dto.visibility },
      select: { visibility: true, lastSeenAt: true },
    });

    return {
      visibility: presence.visibility,
      lastSeenAt: presence.lastSeenAt?.toISOString() ?? null,
    };
  }
}
