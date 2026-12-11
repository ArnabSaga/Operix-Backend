import { HttpStatus } from '@nestjs/common';
import { UserRole, UserStatus } from '../../../generated/prisma/enums.js';
import type { PrismaService } from '../../../src/database/prisma.service.js';
import { PROFILE_ACTIVITY } from '../../../src/modules/profile/profile.constant.js';
import { ProfileService } from '../../../src/modules/profile/profile.service.js';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant.js';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface.js';

const jestApi = import.meta.jest;

const INTERNAL_USER_ID = 'internal-user-secret-id';
const PUBLIC_USER_ID = '5a7b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d';
const TEAM_PUBLIC_ID = '0b0f1d2c-3a4b-4c5d-8e9f-001122334455';

function createViewer(role: UserRole = UserRole.MEMBER): OperixViewer {
  return {
    userId: INTERNAL_USER_ID,
    role,
    status: UserStatus.ACTIVE,
    scope:
      role === UserRole.SUPER_ADMIN
        ? { type: 'GLOBAL' }
        : role === UserRole.ADMIN
          ? { type: 'ADMIN', teamIds: [TEAM_PUBLIC_ID] }
          : { type: 'MEMBER', teamId: TEAM_PUBLIC_ID },
  };
}

function createProfileRecord(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: INTERNAL_USER_ID,
    publicId: PUBLIC_USER_ID,
    name: 'Member A',
    email: 'member-a@operix.test',
    emailVerified: true,
    image: null,
    employeeId: 'EMP-0001',
    designation: 'Reviewer',
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    passwordSetupRequired: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    teamMembership: {
      team: {
        publicId: TEAM_PUBLIC_ID,
        name: 'HELLO TEAM',
      },
    },
    administeredTeams: [],
    ...overrides,
  };
}

function createReadService(record: Record<string, unknown> | null) {
  const findUnique = jestApi.fn().mockResolvedValue(record);
  const prisma = { user: { findUnique } };

  return {
    service: new ProfileService(prisma as unknown as PrismaService),
    prisma,
    findUnique,
  };
}

function createUpdatePrisma(
  options: {
    current?: Record<string, unknown> | null;
  } = {},
) {
  const current =
    options.current === undefined ? createProfileRecord() : options.current;

  const tx = {
    user: {
      findUnique: jestApi.fn().mockResolvedValue(current),
      update: jestApi
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...createProfileRecord(), ...data }),
        ),
    },
    activityLog: {
      create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
    },
  };

  const prisma = {
    $transaction: jestApi.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  };

  return { prisma, tx };
}

function createUpdateService(prisma: ReturnType<typeof createUpdatePrisma>) {
  return new ProfileService(prisma.prisma as unknown as PrismaService);
}

function expectAppException(
  error: unknown,
  input: { status: number; code: string },
): void {
  const exception = error as {
    getStatus: () => number;
    getResponse: () => unknown;
  };

  expect(exception.getStatus()).toBe(input.status);
  expect(exception.getResponse()).toMatchObject({ code: input.code });
}

describe('ProfileService', () => {
  describe('read', () => {
    it('resolves the profile by the viewer identity and exposes only public identity', async () => {
      const test = createReadService(createProfileRecord());

      const profile = await test.service.getProfile(createViewer());

      expect(test.findUnique).toHaveBeenCalledWith({
        where: { id: INTERNAL_USER_ID },
        select: expect.any(Object) as unknown,
      });
      expect(profile).toMatchObject({
        id: PUBLIC_USER_ID,
        name: 'Member A',
        email: 'member-a@operix.test',
        employeeId: 'EMP-0001',
        designation: 'Reviewer',
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
        team: { id: TEAM_PUBLIC_ID, name: 'HELLO TEAM' },
        administeredTeams: [],
        editableFields: ['name', 'designation'],
      });
      expect(JSON.stringify(profile)).not.toContain(INTERNAL_USER_ID);
    });

    it('never selects credential or session columns', async () => {
      const test = createReadService(createProfileRecord());

      await test.service.getProfile(createViewer());

      const select = (test.findUnique.mock.calls[0] as unknown[])[0] as {
        select: Record<string, unknown>;
      };
      expect(select.select).not.toHaveProperty('password');
      expect(select.select).not.toHaveProperty('sessions');
      expect(select.select).not.toHaveProperty('accounts');
      expect(select.select).not.toHaveProperty('registrationRequestId');
    });

    it('returns the administered Teams for an Admin viewer', async () => {
      const test = createReadService(
        createProfileRecord({
          role: UserRole.ADMIN,
          teamMembership: null,
          administeredTeams: [{ publicId: TEAM_PUBLIC_ID, name: 'HELLO TEAM' }],
        }),
      );

      const profile = await test.service.getProfile(
        createViewer(UserRole.ADMIN),
      );

      expect(profile.team).toBeNull();
      expect(profile.administeredTeams).toEqual([
        { id: TEAM_PUBLIC_ID, name: 'HELLO TEAM' },
      ]);
    });

    it('returns nullable employment fields without inventing values', async () => {
      const test = createReadService(
        createProfileRecord({
          employeeId: null,
          designation: null,
          teamMembership: null,
        }),
      );

      const profile = await test.service.getProfile(createViewer());

      expect(profile.employeeId).toBeNull();
      expect(profile.designation).toBeNull();
      expect(profile.team).toBeNull();
    });

    it('rejects a viewer whose account row no longer exists', async () => {
      const test = createReadService(null);

      try {
        await test.service.getProfile(createViewer());
        throw new Error('Expected profile lookup to fail.');
      } catch (error) {
        expectAppException(error, {
          status: HttpStatus.UNAUTHORIZED,
          code: APP_ERROR_CODE.AUTH_REQUIRED,
        });
      }
    });
  });

  describe('update', () => {
    it('writes only name and designation and records the Activity row', async () => {
      const test = createUpdatePrisma();
      const service = createUpdateService(test);

      const profile = await service.updateProfile(createViewer(), {
        name: 'Renamed Member',
        designation: 'Senior Reviewer',
      });

      expect(profile).toMatchObject({
        id: PUBLIC_USER_ID,
        name: 'Renamed Member',
        designation: 'Senior Reviewer',
      });
      expect(test.tx.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: INTERNAL_USER_ID },
          data: { name: 'Renamed Member', designation: 'Senior Reviewer' },
        }),
      );
      expect(test.tx.activityLog.create).toHaveBeenCalledTimes(1);
      expect(test.tx.activityLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorId: INTERNAL_USER_ID,
          action: PROFILE_ACTIVITY.UPDATED,
          entityType: 'USER',
          entityId: INTERNAL_USER_ID,
          metadata: {
            changedFields: ['name', 'designation'],
          },
        }) as unknown,
      });
    });

    it('drops any forged restricted field instead of persisting it', async () => {
      const test = createUpdatePrisma();
      const service = createUpdateService(test);

      const forged = {
        name: 'Renamed Member',
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.SUSPENDED,
        employeeId: 'EMP-9999',
        email: 'attacker@operix.test',
        teamId: TEAM_PUBLIC_ID,
        password: 'attacker-password',
      } as unknown as { name: string };

      await service.updateProfile(createViewer(), forged);

      const updateCall = (
        test.tx.user.update.mock.calls[0] as unknown[]
      )[0] as {
        data: Record<string, unknown>;
      };
      expect(updateCall.data).toEqual({ name: 'Renamed Member' });
      expect(Object.keys(updateCall.data)).toEqual(['name']);

      const activity = (
        test.tx.activityLog.create.mock.calls[0] as unknown[]
      )[0] as {
        data: { metadata: unknown };
      };
      const serialized = JSON.stringify(activity.data.metadata);
      expect(serialized).not.toContain('role');
      expect(serialized).not.toContain('employeeId');
      expect(serialized).not.toContain('password');
    });

    it('clears designation when null is sent explicitly', async () => {
      const test = createUpdatePrisma();
      const service = createUpdateService(test);

      await service.updateProfile(createViewer(), { designation: null });

      expect(test.tx.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { designation: null } }),
      );
    });

    it('returns the current profile without a write or Activity row when nothing changes', async () => {
      const test = createUpdatePrisma();
      const service = createUpdateService(test);

      await expect(
        service.updateProfile(createViewer(), {
          name: 'Member A',
          designation: 'Reviewer',
        }),
      ).resolves.toMatchObject({ name: 'Member A', designation: 'Reviewer' });

      expect(test.tx.user.update).not.toHaveBeenCalled();
      expect(test.tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('does not write when the request is empty', async () => {
      const test = createUpdatePrisma();
      const service = createUpdateService(test);

      await service.updateProfile(createViewer(), {});

      expect(test.tx.user.update).not.toHaveBeenCalled();
      expect(test.tx.activityLog.create).not.toHaveBeenCalled();
    });

    it('rejects a viewer whose account row no longer exists without writing', async () => {
      const test = createUpdatePrisma({ current: null });
      const service = createUpdateService(test);

      try {
        await service.updateProfile(createViewer(), { name: 'Nope' });
        throw new Error('Expected profile update to fail.');
      } catch (error) {
        expectAppException(error, {
          status: HttpStatus.UNAUTHORIZED,
          code: APP_ERROR_CODE.AUTH_REQUIRED,
        });
      }

      expect(test.tx.user.update).not.toHaveBeenCalled();
      expect(test.tx.activityLog.create).not.toHaveBeenCalled();
    });
  });
});
