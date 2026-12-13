import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { AiModule } from '../../shared/ai/ai.module.js';
import { OperixAuthModule } from '../auth/auth.module.js';
import { ChatAccessService } from './chat-access.service.js';
import { ChatChannelService } from './chat-channel.service.js';
import { ChatConversationService } from './chat-conversation.service.js';
import { ChatMessageService } from './chat-message.service.js';
import { ChatPresenceService } from './chat-presence.service.js';
import { ChatReactionService } from './chat-reaction.service.js';
import { ChatReadPositionService } from './chat-read-position.service.js';
import { ChatSearchService } from './chat-search.service.js';
import { ConnectSummaryCooldown } from './connect-summary-cooldown.js';
import { ConnectSummaryService } from './connect-summary.service.js';
import { ConnectChannelController } from './connect-channel.controller.js';
import { ConnectController } from './connect.controller.js';
import { ConnectEventPublisher } from './realtime/connect-event.publisher.js';
import { ConnectGateway } from './realtime/connect.gateway.js';
import { ConnectMaintenanceService } from './realtime/connect-maintenance.service.js';
import { ConnectPresenceService } from './realtime/connect-presence.service.js';
import { ConnectRateLimiter } from './realtime/connect-rate-limiter.service.js';
import {
  CONNECT_REALTIME_OPTIONS,
  connectRealtimeOptionsFromConfig,
} from './realtime/connect-realtime.options.js';
import { ConnectSocketRegistry } from './realtime/connect-socket.registry.js';
import { ConnectSubscriptionService } from './realtime/connect-subscription.service.js';
import { ConnectTypingService } from './realtime/connect-typing.service.js';
import { ConnectWsAuthService } from './realtime/connect-ws-auth.service.js';

/**
 * Operix Connect — CONNECT-B2 REST foundation plus the CONNECT-B3 real-time
 * transport.
 *
 * The gateway is single-instance by design: it owns in-memory presence, typing
 * and rate-limit state, and the post-commit publisher emits to sockets attached
 * to this process only. Distributed fan-out needs a hosting and shared-state
 * decision and is intentionally absent.
 */
@Module({
  imports: [PrismaModule, OperixAuthModule, AiModule],
  controllers: [ConnectController, ConnectChannelController],
  providers: [
    ChatAccessService,
    ChatConversationService,
    ChatMessageService,
    ChatReactionService,
    ChatReadPositionService,
    ChatPresenceService,
    ChatChannelService,
    ChatSearchService,
    ConnectSummaryService,
    ConnectSummaryCooldown,
    {
      provide: CONNECT_REALTIME_OPTIONS,
      inject: [ConfigService],
      useFactory: connectRealtimeOptionsFromConfig,
    },
    ConnectSocketRegistry,
    ConnectRateLimiter,
    ConnectEventPublisher,
    ConnectPresenceService,
    ConnectTypingService,
    ConnectWsAuthService,
    ConnectSubscriptionService,
    ConnectMaintenanceService,
    ConnectGateway,
  ],
  exports: [ConnectSubscriptionService],
})
export class ConnectModule {}
