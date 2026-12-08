import {
  Body,
  Controller,
  Get,
  Post,
  Put,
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
import {
  CreateKpiObjectiveDto,
  ReadKpiWorkspaceDto,
  SetKpiTargetDto,
} from './kpi.dto.js';
import { KpiService } from './kpi.service.js';

@ApiTags('kpi')
@Controller('kpi')
@UseGuards(ViewerContextGuard, AccountStatusGuard, OperixRoleGuard)
export class KpiController {
  constructor(private readonly kpi: KpiService) {}

  @Get('workspace')
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  read(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: ReadKpiWorkspaceDto,
  ) {
    return this.kpi.read(viewer, query);
  }

  @Post('objectives')
  @RequireRoles(UserRole.SUPER_ADMIN)
  createObjective(
    @CurrentViewer() viewer: OperixViewer,
    @Body() input: CreateKpiObjectiveDto,
  ) {
    return this.kpi.createObjective(viewer, input);
  }

  @Put('targets')
  @RequireRoles(UserRole.SUPER_ADMIN)
  setTarget(
    @CurrentViewer() viewer: OperixViewer,
    @Body() input: SetKpiTargetDto,
  ) {
    return this.kpi.setTarget(viewer, input);
  }
}
