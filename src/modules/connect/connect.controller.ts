import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '../../../generated/prisma/enums.js';
import { AccountStatusGuard } from '../../shared/auth/account-status.guard.js';
import { CurrentViewer } from '../../shared/auth/current-viewer.decorator.js';
import { OperixRoleGuard } from '../../shared/auth/operix-role.guard.js';
import { RequireRoles } from '../../shared/auth/require-roles.decorator.js';
import { ViewerContextGuard } from '../../shared/auth/viewer-context.guard.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { PublicIdPipe } from '../../shared/identity/public-id.pipe.js';
import { PaginationQueryDto } from '../../shared/pagination/pagination.dto.js';
import { OperixUserThrottlerGuard } from '../../shared/rate-limit/operix-user-throttler.guard.js';
import { UserThrottled } from '../../shared/rate-limit/user-throttled.decorator.js';
import { ChatConversationService } from './chat-conversation.service.js';
import { ChatMessageService } from './chat-message.service.js';
import { ChatPresenceService } from './chat-presence.service.js';
import { ChatReactionService } from './chat-reaction.service.js';
import { ChatReadPositionService } from './chat-read-position.service.js';
import { ChatSearchService } from './chat-search.service.js';
import {
  CONNECT_SUMMARY_RATE_TTL_MS,
  CONNECT_SUMMARY_REQUESTS_PER_HOUR,
} from './connect-summary.constant.js';
import { ConnectSummaryService } from './connect-summary.service.js';
import { AddReactionDto } from './dto/add-reaction.dto.js';
import { CreateDirectConversationDto } from './dto/create-direct-conversation.dto.js';
import { ListMessagesQueryDto } from './dto/list-messages-query.dto.js';
import { ListRecipientQueryDto } from './dto/list-recipient-query.dto.js';
import { MarkReadDto } from './dto/mark-read.dto.js';
import { SearchMessagesQueryDto } from './dto/search-messages-query.dto.js';
import { SendMessageDto } from './dto/send-message.dto.js';
import { SummarizeConversationDto } from './dto/summarize-conversation.dto.js';
import { UpdatePresenceDto } from './dto/update-presence.dto.js';

/**
 * CONNECT-B2 — conversation, message, reaction, read-position and presence
 * surface.
 *
 * The caller is always derived from the authenticated session. No route accepts
 * an actor or sender id, so a client cannot assert identity. Inactive and
 * suspended accounts are stopped by AccountStatusGuard before any service runs.
 */
@ApiTags('connect')
@Controller('connect')
@UseGuards(ViewerContextGuard, AccountStatusGuard, OperixRoleGuard)
@RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER)
export class ConnectController {
  constructor(
    private readonly conversations: ChatConversationService,
    private readonly messages: ChatMessageService,
    private readonly reactions: ChatReactionService,
    private readonly readPositions: ChatReadPositionService,
    private readonly presence: ChatPresenceService,
    private readonly search: ChatSearchService,
    private readonly summaries: ConnectSummaryService,
  ) {}

  /**
   * CONNECT-B4 — authorized message search. Every filter is optional; without
   * `q` this is a bounded browse of the viewer's readable messages rather than a
   * ranked search. A channel is addressed by its conversation public UUID.
   */
  @Get('search')
  searchMessages(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: SearchMessagesQueryDto,
  ) {
    return this.search.searchMessages(viewer, query);
  }

  @Get('recipients')
  listRecipients(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: ListRecipientQueryDto,
  ) {
    return this.conversations.listRecipients(viewer, query);
  }

  @Post('conversations/direct')
  @HttpCode(HttpStatus.OK)
  createDirectConversation(
    @CurrentViewer() viewer: OperixViewer,
    @Body() dto: CreateDirectConversationDto,
  ) {
    return this.conversations.createDirectConversation(viewer, dto);
  }

  @Get('conversations')
  listConversations(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: PaginationQueryDto,
  ) {
    return this.conversations.listConversations(viewer, query);
  }

  @Get('conversations/:conversationId')
  getConversation(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
  ) {
    return this.conversations.getConversation(viewer, conversationId);
  }

  @Get('conversations/:conversationId/messages')
  listMessages(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Query() query: ListMessagesQueryDto,
  ) {
    return this.messages.listMessages(viewer, conversationId, query);
  }

  @Post('conversations/:conversationId/messages')
  sendMessage(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: SendMessageDto,
  ) {
    return this.messages.sendMessage(viewer, conversationId, dto);
  }

  @Post('conversations/:conversationId/read')
  @HttpCode(HttpStatus.OK)
  markRead(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: MarkReadDto,
  ) {
    return this.readPositions.markRead(viewer, conversationId, dto);
  }

  /**
   * CONNECT-AI1 — advisory summary of a conversation the caller can read.
   *
   * Authorization is the ordinary Connect read gate, re-checked after
   * generation. The route is POST because it may consume provider quota, but it
   * creates no record and returns the summary inline only.
   */
  @Post('conversations/:conversationId/summary')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OperixUserThrottlerGuard)
  @UserThrottled()
  @Throttle({
    default: {
      limit: CONNECT_SUMMARY_REQUESTS_PER_HOUR,
      ttl: CONNECT_SUMMARY_RATE_TTL_MS,
    },
  })
  summarizeConversation(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: SummarizeConversationDto,
  ) {
    return this.summaries.summarizeConversation(viewer, conversationId, dto);
  }

  @Post('conversations/:conversationId/messages/:messageId/reactions')
  @HttpCode(HttpStatus.OK)
  addReaction(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Param('messageId', PublicIdPipe) messageId: string,
    @Body() dto: AddReactionDto,
  ) {
    return this.reactions.addReaction(
      viewer,
      conversationId,
      messageId,
      dto.emoji,
    );
  }

  @Delete('conversations/:conversationId/messages/:messageId/reactions')
  @HttpCode(HttpStatus.OK)
  removeReaction(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Param('messageId', PublicIdPipe) messageId: string,
    @Query('emoji') emoji?: string | string[],
  ) {
    return this.reactions.removeReaction(
      viewer,
      conversationId,
      messageId,
      typeof emoji === 'string' ? emoji : '',
    );
  }

  @Get('presence')
  getPresence(@CurrentViewer() viewer: OperixViewer) {
    return this.presence.getPresence(viewer);
  }

  @Patch('presence')
  updatePresence(
    @CurrentViewer() viewer: OperixViewer,
    @Body() dto: UpdatePresenceDto,
  ) {
    return this.presence.updatePresence(viewer, dto);
  }
}
