import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
import { AdminPromotionService } from './admin-promotion.service.js';
import { ApproveAdminPromotionRequestDto } from './dto/approve-admin-promotion-request.dto.js';
import { CreateAdminPromotionRequestDto } from './dto/create-admin-promotion-request.dto.js';
import { ListAdminPromotionRequestsQueryDto } from './dto/list-admin-promotion-requests-query.dto.js';
import { RejectAdminPromotionRequestDto } from './dto/reject-admin-promotion-request.dto.js';

@ApiTags('admin-promotion-requests')
@Controller('admin-promotion-requests')
@UseGuards(ViewerContextGuard, AccountStatusGuard, OperixRoleGuard)
export class AdminPromotionController {
  constructor(private readonly service: AdminPromotionService) {}

  @Post()
  @RequireRoles(UserRole.MEMBER)
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  createRequest(
    @CurrentViewer() viewer: OperixViewer,
    @Body() dto: CreateAdminPromotionRequestDto,
  ) {
    return this.service.createRequest(viewer, dto);
  }

  // Static `me` route is declared before `:requestId` so it is never captured
  // as a public identifier.
  @Get('me')
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER)
  getMyStatus(@CurrentViewer() viewer: OperixViewer) {
    return this.service.getMyStatus(viewer);
  }

  @Get()
  @RequireRoles(UserRole.SUPER_ADMIN)
  listRequests(@Query() query: ListAdminPromotionRequestsQueryDto) {
    return this.service.listRequests(query);
  }

  @Get(':requestId')
  @RequireRoles(UserRole.SUPER_ADMIN)
  getRequest(@Param('requestId', PublicIdPipe) requestId: string) {
    return this.service.getRequest(requestId);
  }

  @Post(':requestId/approve')
  @RequireRoles(UserRole.SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  approve(
    @CurrentViewer() viewer: OperixViewer,
    @Param('requestId', PublicIdPipe) requestId: string,
    @Body() dto: ApproveAdminPromotionRequestDto,
  ) {
    return this.service.approve(viewer, requestId, dto);
  }

  @Post(':requestId/reject')
  @RequireRoles(UserRole.SUPER_ADMIN)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  reject(
    @CurrentViewer() viewer: OperixViewer,
    @Param('requestId', PublicIdPipe) requestId: string,
    @Body() dto: RejectAdminPromotionRequestDto,
  ) {
    return this.service.reject(viewer, requestId, dto);
  }
}
