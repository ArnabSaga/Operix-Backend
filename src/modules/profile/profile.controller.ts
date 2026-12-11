import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { UserRole } from '../../../generated/prisma/enums.js';
import { AccountStatusGuard } from '../../shared/auth/account-status.guard.js';
import { CurrentViewer } from '../../shared/auth/current-viewer.decorator.js';
import { OperixRoleGuard } from '../../shared/auth/operix-role.guard.js';
import { RequireRoles } from '../../shared/auth/require-roles.decorator.js';
import { ViewerContextGuard } from '../../shared/auth/viewer-context.guard.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { ProfileService } from './profile.service.js';

/**
 * UI-USER-PROFILE-B1.
 *
 * Self-service profile for the authenticated caller. The route has no subject
 * parameter: the service always resolves the ViewerContextGuard identity, so an
 * active account can read and update only its own permitted fields. Inactive
 * and suspended accounts are stopped by AccountStatusGuard before the service
 * runs. Administrator account workflows remain `/admins` and `/members`.
 */
@ApiTags('profile')
@Controller('profile')
@UseGuards(ViewerContextGuard, AccountStatusGuard, OperixRoleGuard)
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get()
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER)
  @ApiOkResponse({
    description: "Returns the authenticated viewer's own profile.",
  })
  getProfile(@CurrentViewer() viewer: OperixViewer) {
    return this.profileService.getProfile(viewer);
  }

  @Patch()
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER)
  @ApiOkResponse({
    description: 'Updates the authenticated viewer own permitted fields.',
  })
  updateProfile(
    @CurrentViewer() viewer: OperixViewer,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.profileService.updateProfile(viewer, dto);
  }
}
