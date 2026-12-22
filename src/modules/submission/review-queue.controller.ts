import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { UserRole } from '../../../generated/prisma/enums.js';
import { AccountStatusGuard } from '../../shared/auth/account-status.guard.js';
import { CurrentViewer } from '../../shared/auth/current-viewer.decorator.js';
import { OperixRoleGuard } from '../../shared/auth/operix-role.guard.js';
import { RequireRoles } from '../../shared/auth/require-roles.decorator.js';
import { ViewerContextGuard } from '../../shared/auth/viewer-context.guard.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { ReviewService } from './review.service.js';

/**
 * Authorized pending-review discovery. Only reviewers (`ADMIN`/`SUPER_ADMIN`)
 * can reach the queue; the service applies the same current-authority rule as
 * the review action itself.
 */
@ApiTags('submissions')
@Controller('reviews')
@UseGuards(ViewerContextGuard, AccountStatusGuard, OperixRoleGuard)
export class ReviewQueueController {
  constructor(private readonly reviewService: ReviewService) {}

  @Get('pending')
  @RequireRoles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  listPendingReviews(@CurrentViewer() viewer: OperixViewer) {
    return this.reviewService.listPendingReviews(viewer);
  }
}
