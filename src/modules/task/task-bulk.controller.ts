import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '../../../generated/prisma/enums.js';
import { AccountStatusGuard } from '../../shared/auth/account-status.guard.js';
import { CurrentViewer } from '../../shared/auth/current-viewer.decorator.js';
import { OperixRoleGuard } from '../../shared/auth/operix-role.guard.js';
import { RequireRoles } from '../../shared/auth/require-roles.decorator.js';
import { ViewerContextGuard } from '../../shared/auth/viewer-context.guard.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import {
  BulkRecipientOptionsQueryDto,
  BulkRecipientPreviewQueryDto,
} from './dto/bulk-recipient-preview-query.dto.js';
import { CreateBulkTaskDto } from './dto/create-bulk-task.dto.js';
import { TaskBulkService } from './task-bulk.service.js';

@ApiTags('tasks')
@Controller('tasks/bulk')
@UseGuards(ViewerContextGuard, AccountStatusGuard, OperixRoleGuard)
export class TaskBulkController {
  constructor(private readonly taskBulkService: TaskBulkService) {}

  /**
   * Read-only recipient eligibility preview. Registered before the parameterized
   * `tasks/:taskId` routes so the static `recipients` segment is never treated
   * as a Task public id.
   */
  @Get('recipients')
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  previewRecipients(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: BulkRecipientPreviewQueryDto,
  ) {
    return this.taskBulkService.previewBulkRecipients(
      viewer,
      query.scope,
      query.teamId,
      query.recipientMode,
      query.recipientIds,
    );
  }

  @Get('recipient-options')
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  recipientOptions(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: BulkRecipientOptionsQueryDto,
  ) {
    return this.taskBulkService.getRecipientOptions(viewer, query);
  }

  @Post()
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  createBulkTask(
    @CurrentViewer() viewer: OperixViewer,
    @Body() dto: CreateBulkTaskDto,
  ) {
    return this.taskBulkService.createBulkTask(viewer, dto);
  }
}
