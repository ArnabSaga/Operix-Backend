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
import { UserRole } from '../../../generated/prisma/enums.js';
import { AccountStatusGuard } from '../../shared/auth/account-status.guard.js';
import { CurrentViewer } from '../../shared/auth/current-viewer.decorator.js';
import { OperixRoleGuard } from '../../shared/auth/operix-role.guard.js';
import { RequireRoles } from '../../shared/auth/require-roles.decorator.js';
import { ViewerContextGuard } from '../../shared/auth/viewer-context.guard.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { PublicIdPipe } from '../../shared/identity/public-id.pipe.js';
import { ChatChannelService } from './chat-channel.service.js';
import { AddChannelParticipantDto } from './dto/add-channel-participant.dto.js';
import { CreateChannelDto } from './dto/create-channel.dto.js';
import { ListChannelQueryDto } from './dto/list-channel-query.dto.js';
import { TransferChannelOwnershipDto } from './dto/transfer-channel-ownership.dto.js';
import { UpdateChannelDto } from './dto/update-channel.dto.js';

/**
 * Channel discovery and lifecycle.
 *
 * The channel's public identifier is the conversation UUID: `chat_channel` has
 * no separate public id in CONNECT-B1, and exposing the internal cuid is
 * forbidden. Every route is authorized server-side; discovery never grants
 * history access.
 */
@ApiTags('connect')
@Controller('connect/channels')
@UseGuards(ViewerContextGuard, AccountStatusGuard, OperixRoleGuard)
@RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER)
export class ConnectChannelController {
  constructor(private readonly channels: ChatChannelService) {}

  @Get()
  listChannels(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: ListChannelQueryDto,
  ) {
    return this.channels.listChannels(viewer, query);
  }

  @Post()
  createChannel(
    @CurrentViewer() viewer: OperixViewer,
    @Body() dto: CreateChannelDto,
  ) {
    return this.channels.createChannel(viewer, dto);
  }

  @Get(':conversationId')
  getChannel(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
  ) {
    return this.channels.getChannel(viewer, conversationId);
  }

  @Patch(':conversationId')
  updateChannel(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: UpdateChannelDto,
  ) {
    return this.channels.updateChannel(viewer, conversationId, dto);
  }

  @Post(':conversationId/join')
  @HttpCode(HttpStatus.OK)
  joinChannel(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
  ) {
    return this.channels.joinChannel(viewer, conversationId);
  }

  @Post(':conversationId/participants')
  @HttpCode(HttpStatus.OK)
  addParticipant(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: AddChannelParticipantDto,
  ) {
    return this.channels.addParticipant(viewer, conversationId, dto);
  }

  @Delete(':conversationId/participants/:userId')
  @HttpCode(HttpStatus.OK)
  removeParticipant(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Param('userId', PublicIdPipe) userId: string,
  ) {
    return this.channels.removeParticipant(viewer, conversationId, userId);
  }

  @Post(':conversationId/leave')
  @HttpCode(HttpStatus.OK)
  leaveChannel(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
  ) {
    return this.channels.leaveChannel(viewer, conversationId);
  }

  @Post(':conversationId/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  transferOwnership(
    @CurrentViewer() viewer: OperixViewer,
    @Param('conversationId', PublicIdPipe) conversationId: string,
    @Body() dto: TransferChannelOwnershipDto,
  ) {
    return this.channels.transferOwnership(viewer, conversationId, dto);
  }
}
