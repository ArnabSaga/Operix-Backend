import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { OperixAuthModule } from '../auth/auth.module.js';
import { ChatAccessService } from './chat-access.service.js';
import { ChatChannelService } from './chat-channel.service.js';
import { ChatConversationService } from './chat-conversation.service.js';
import { ChatMessageService } from './chat-message.service.js';
import { ChatPresenceService } from './chat-presence.service.js';
import { ChatReactionService } from './chat-reaction.service.js';
import { ChatReadPositionService } from './chat-read-position.service.js';
import { ConnectChannelController } from './connect-channel.controller.js';
import { ConnectController } from './connect.controller.js';

/**
 * CONNECT-B2 — Operix Connect REST foundation.
 *
 * No WebSocket gateway, no presence simulation, no search and no AI summary is
 * registered here. Those belong to CONNECT-B3/B4 and are intentionally absent.
 */
@Module({
  imports: [PrismaModule, OperixAuthModule],
  controllers: [ConnectController, ConnectChannelController],
  providers: [
    ChatAccessService,
    ChatConversationService,
    ChatMessageService,
    ChatReactionService,
    ChatReadPositionService,
    ChatPresenceService,
    ChatChannelService,
  ],
})
export class ConnectModule {}
