import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { UserRole, UserStatus } from '../../../generated/prisma/enums';
import { AccountStatusGuard } from '../../../src/shared/auth/account-status.guard';
import { OPERIX_REQUIRED_ROLES_METADATA_KEY } from '../../../src/shared/auth/auth-metadata.constant';
import { OperixRoleGuard } from '../../../src/shared/auth/operix-role.guard';
import { ViewerContextGuard } from '../../../src/shared/auth/viewer-context.guard';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { DashboardController } from '../../../src/modules/dashboard/dashboard.controller';
import type { DashboardService } from '../../../src/modules/dashboard/dashboard.service';

const jestApi = import.meta.jest;

function handler(): object {
  return (
    DashboardController.prototype as unknown as {
      getTopContributors: object;
    }
  ).getTopContributors;
}

describe('DashboardController — top contributors route (UI-D05-C3-B1)', () => {
  it('lives under the dashboard route with the established guard chain', () => {
    expect(Reflect.getMetadata(PATH_METADATA, DashboardController)).toBe(
      'dashboard',
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, DashboardController)).toEqual([
      ViewerContextGuard,
      AccountStatusGuard,
      OperixRoleGuard,
    ]);
  });

  it('is a GET on top-contributors', () => {
    expect(Reflect.getMetadata(PATH_METADATA, handler())).toBe(
      'top-contributors',
    );
  });

  it('authorizes every role, because each role receives its own scope', () => {
    expect(
      Reflect.getMetadata(OPERIX_REQUIRED_ROLES_METADATA_KEY, handler()),
    ).toEqual([UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER]);
  });

  it('forwards only the authenticated viewer and accepts no query parameters', () => {
    const getTopContributors = jestApi.fn().mockResolvedValue({ entries: [] });
    const controller = new DashboardController({
      getTopContributors,
    } as unknown as DashboardService);
    const viewer = {
      userId: 'member-a',
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      scope: { type: 'MEMBER', teamId: 'team-a' },
    } as OperixViewer;

    void controller.getTopContributors(viewer);

    expect(getTopContributors).toHaveBeenCalledTimes(1);
    // Exactly one argument: scope, window and population are server-derived,
    // so a client cannot widen its own visibility through the call.
    expect(getTopContributors).toHaveBeenCalledWith(viewer);
    expect(getTopContributors.mock.calls[0]).toHaveLength(1);
  });
});
