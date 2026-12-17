import {
  Body,
  Controller,
  Delete,
  Get,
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
import {
  OPEN_OPS_MESSAGE_RATE_LIMIT,
  OPEN_OPS_MESSAGE_RATE_TTL_MS,
} from './assistant-conversation.constant.js';
import { AssistantConversationService } from './assistant-conversation.service.js';
import { CreateAssistantConversationDto } from './dto/create-assistant-conversation.dto.js';
import { DeleteAssistantConversationQueryDto } from './dto/delete-assistant-conversation.dto.js';
import { RenameAssistantConversationDto } from './dto/rename-assistant-conversation.dto.js';
import { SendAssistantMessageDto } from './dto/send-assistant-message.dto.js';

/**
 * AI-OPS-B1 — private Open Ops conversation surface.
 *
 * Same guard order as the existing Ask Operix controller. Ownership is always
 * derived from the authenticated viewer; no route accepts a userId, role or
 * system-role message. `POST .../messages` is the only route that calls the AI
 * pipeline and carries a per-user rate budget marked `@UserThrottled()`.
 */
@ApiTags('assistant')
@Controller('assistant/conversations')
@UseGuards(
  ViewerContextGuard,
  AccountStatusGuard,
  OperixRoleGuard,
  OperixUserThrottlerGuard,
)
@RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER)
export class AssistantConversationController {
  constructor(private readonly conversations: AssistantConversationService) {}

  @Post()
  create(
    @CurrentViewer() viewer: OperixViewer,
    @Body() dto: CreateAssistantConversationDto,
  ) {
    return this.conversations.createConversation(viewer, dto);
  }

  @Get()
  list(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: PaginationQueryDto,
  ) {
    return this.conversations.listConversations(viewer, query);
  }

  @Get(':conversationId')
  get(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
  ) {
    return this.conversations.getConversation(viewer, conversationId);
  }

  @Patch(':conversationId')
  rename(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: RenameAssistantConversationDto,
  ) {
    return this.conversations.renameConversation(viewer, conversationId, dto);
  }

  @Delete(':conversationId')
  remove(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Query() query: DeleteAssistantConversationQueryDto,
  ) {
    return this.conversations.deleteConversation(viewer, conversationId, query);
  }

  @Get(':conversationId/messages')
  listMessages(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.conversations.listMessages(viewer, conversationId, query);
  }

  @Post(':conversationId/messages')
  @UserThrottled()
  @Throttle({
    default: {
      limit: OPEN_OPS_MESSAGE_RATE_LIMIT,
      ttl: OPEN_OPS_MESSAGE_RATE_TTL_MS,
    },
  })
  sendMessage(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: SendAssistantMessageDto,
  ) {
    return this.conversations.sendMessage(viewer, conversationId, dto);
  }
}
