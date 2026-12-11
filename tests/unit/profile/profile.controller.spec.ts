import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { UserRole, UserStatus } from '../../../generated/prisma/enums.js';
import { AccountStatusGuard } from '../../../src/shared/auth/account-status.guard.js';
import { OPERIX_REQUIRED_ROLES_METADATA_KEY } from '../../../src/shared/auth/auth-metadata.constant.js';
import { OperixRoleGuard } from '../../../src/shared/auth/operix-role.guard.js';
import { ViewerContextGuard } from '../../../src/shared/auth/viewer-context.guard.js';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface.js';
import { ProfileController } from '../../../src/modules/profile/profile.controller.js';
import type { ProfileService } from '../../../src/modules/profile/profile.service.js';

const jestApi = import.meta.jest;

const ALL_ROLES = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MEMBER];

const viewer: OperixViewer = {
  userId: 'internal-user-id',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: null },
};

function handlerOf(name: 'getProfile' | 'updateProfile'): object {
  return Object.getOwnPropertyDescriptor(ProfileController.prototype, name)
    ?.value as object;
}

describe('ProfileController', () => {
  it('is mounted at a subject-free /profile route', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ProfileController)).toBe(
      'profile',
    );

    for (const name of ['getProfile', 'updateProfile'] as const) {
      expect(Reflect.getMetadata(PATH_METADATA, handlerOf(name))).toBe('/');
    }

    expect(Reflect.getMetadata(PATH_METADATA, ProfileController)).not.toContain(
      ':',
    );

    expect(Reflect.getMetadata(METHOD_METADATA, handlerOf('getProfile'))).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(METHOD_METADATA, handlerOf('updateProfile')),
    ).toBe(RequestMethod.PATCH);
  });

  it('requires authentication, an active account and all three roles on both handlers', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      ProfileController,
    ) as unknown;

    expect(guards).toEqual([
      ViewerContextGuard,
      AccountStatusGuard,
      OperixRoleGuard,
    ]);

    for (const name of ['getProfile', 'updateProfile'] as const) {
      expect(
        Reflect.getMetadata(
          OPERIX_REQUIRED_ROLES_METADATA_KEY,
          handlerOf(name),
        ),
      ).toEqual(ALL_ROLES);
    }
  });

  it('delegates to the service with the resolved viewer and no target identity', async () => {
    const getProfile = jestApi.fn().mockResolvedValue({ id: 'public-user-id' });
    const updateProfile = jestApi
      .fn()
      .mockResolvedValue({ id: 'public-user-id' });
    const controller = new ProfileController({
      getProfile,
      updateProfile,
    } as unknown as ProfileService);

    await controller.getProfile(viewer);
    expect(getProfile).toHaveBeenCalledWith(viewer);
    expect(getProfile).toHaveBeenCalledTimes(1);

    await controller.updateProfile(viewer, { name: 'Renamed' });
    expect(updateProfile).toHaveBeenCalledWith(viewer, { name: 'Renamed' });
    expect(updateProfile).toHaveBeenCalledTimes(1);
  });
});
