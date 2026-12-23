import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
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
import { PublicIdPipe } from '../../shared/identity/public-id.pipe.js';
import {
  CreateKpiObjectiveDto,
  ReadKpiPeriodDto,
  ReadKpiWorkspaceDto,
  SetKpiTargetDto,
  UpdateKpiObjectiveDto,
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

  @Get('periods')
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  readPeriods(
    @CurrentViewer() viewer: OperixViewer,
    @Query() query: ReadKpiPeriodDto,
  ) {
    return this.kpi.readPeriods(viewer, query);
  }

  @Post('objectives')
  @RequireRoles(UserRole.SUPER_ADMIN)
  createObjective(
    @CurrentViewer() viewer: OperixViewer,
    @Body() input: CreateKpiObjectiveDto,
  ) {
    return this.kpi.createObjective(viewer, input);
  }

  @Patch('objectives/:objectiveId')
  @RequireRoles(UserRole.SUPER_ADMIN)
  updateObjective(
    @CurrentViewer() viewer: OperixViewer,
    @Param('objectiveId', PublicIdPipe) objectiveId: string,
    @Body() input: UpdateKpiObjectiveDto,
  ) {
    return this.kpi.updateObjective(viewer, objectiveId, input);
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
