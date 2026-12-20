import { HttpStatus } from '@nestjs/common';
import { UserRole, UserStatus } from '../../../generated/prisma/enums';
import { PrismaService } from '../../../src/database/prisma.service';
import { TeamService } from '../../../src/modules/team/team.service';
import { AccountProvisioningService } from '../../../src/modules/user-management/account-provisioning.service';
import { MemberService } from '../../../src/modules/user-management/member/member.service';
import { createSubscriptionStub } from '../../support/connect/subscription.stub';
import {
  buildManagedMemberWhere,
  buildMemberListWhere,
  buildMemberScopeWhere,
} from '../../../src/modules/user-management/member/member-scope.policy';
import { USER_MANAGEMENT_ERROR_CODE } from '../../../src/modules/user-management/user-management.constant';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import type { MailService } from '../../../src/shared/mail/mail.service';

const jestApi = import.meta.jest;

const TEAM_PUBLIC_ID = '0b0f1d2c-3a4b-4c5d-8e9f-001122334455';

function createViewer(role: UserRole): OperixViewer {
  return {
    userId: 'viewer-a',
    role,
    status: UserStatus.ACTIVE,
    scope:
      role === UserRole.SUPER_ADMIN
        ? { type: 'GLOBAL' }
        : { type: 'ADMIN', teamIds: ['team-a'] },
  };
}

function expectAppException(
  error: unknown,
  input: {
    status: number;
    code: string;
  },
): void {
  const exception = error as {
    getStatus: () => number;
    getResponse: () => unknown;
  };

  expect(exception.getStatus()).toBe(input.status);
  expect(exception.getResponse()).toMatchObject({
    code: input.code,
  });
}

describe('member scope policy', () => {
  it('scopes Admin viewers to their own team members', () => {
    expect(buildMemberScopeWhere(createViewer(UserRole.ADMIN))).toMatchObject({
      role: UserRole.MEMBER,
      teamMembership: {
        teamId: {
          in: ['team-a'],
        },
      },
    });
  });
});

describe('member list policy', () => {
  it('adds an active Member Team predicate on top of the viewer scope', () => {
    expect(
      buildMemberListWhere(createViewer(UserRole.ADMIN), TEAM_PUBLIC_ID),
    ).toEqual({
      AND: [
        {
          role: UserRole.MEMBER,
          teamMembership: { teamId: { in: ['team-a'] } },
        },
        {
          role: UserRole.MEMBER,
          status: UserStatus.ACTIVE,
          teamMembership: { team: { publicId: TEAM_PUBLIC_ID } },
        },
      ],
    });
  });

  it('is exactly the previous predicate when no Team is requested', () => {
    expect(buildMemberListWhere(createViewer(UserRole.ADMIN))).toEqual(
      buildMemberScopeWhere(createViewer(UserRole.ADMIN)),
    );
    expect(buildMemberListWhere(createViewer(UserRole.SUPER_ADMIN))).toEqual(
      buildMemberScopeWhere(createViewer(UserRole.SUPER_ADMIN)),
    );
  });

  it('keeps a foreign Team additive, so the viewer scope always holds', () => {
    const where = buildMemberListWhere(
      createViewer(UserRole.ADMIN),
      TEAM_PUBLIC_ID,
    );

    expect(where).toHaveProperty('AND');
    const clauses = (where as { AND: unknown[] }).AND;
    expect(clauses).toHaveLength(2);
    expect(clauses[0]).toEqual(
      buildMemberScopeWhere(createViewer(UserRole.ADMIN)),
    );
  });
});

describe('managed member policy', () => {
  it('authorizes on the live Team admin relation, not the request Team snapshot', () => {
    const viewer = createViewer(UserRole.ADMIN);
    const where = buildManagedMemberWhere(viewer);

    expect(where).toEqual({
      role: UserRole.MEMBER,
      teamMembership: { team: { adminId: 'viewer-a' } },
    });
    // The request-start snapshot must not appear anywhere in the predicate.
    expect(JSON.stringify(where)).not.toContain('team-a');
    expect(JSON.stringify(where)).not.toContain('"in"');
  });

  it('keeps the organization-wide policy for a Super Admin', () => {
    expect(buildManagedMemberWhere(createViewer(UserRole.SUPER_ADMIN))).toEqual(
      {
        role: UserRole.MEMBER,
      },
    );
  });
});

describe('MemberService', () => {
  function createMemberRecord() {
    return {
      id: 'member-a',
      publicId: 'member-a',
      name: 'Member A',
      email: 'member-a@example.com',
      employeeId: null,
      designation: null,
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
  }

  function createListPrisma() {
    return {
      user: {
        findMany: jestApi.fn().mockResolvedValue([createMemberRecord()]),
        count: jestApi.fn().mockResolvedValue(1),
      },
    };
  }

  function createListService(prisma: ReturnType<typeof createListPrisma>) {
    return new MemberService(
      prisma as unknown as PrismaService,
      {} as AccountProvisioningService,
      {} as TeamService,
      {} as MailService,
      createSubscriptionStub(),
    );
  }

  function createUpdatePrisma(
    options: { member?: Record<string, unknown> | null } = {},
  ) {
    const memberRecord =
      options.member === undefined ? createMemberRecord() : options.member;
    const tx = {
      user: {
        findFirst: jestApi.fn().mockResolvedValue(memberRecord),
        update: jestApi
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
            Promise.resolve({ ...createMemberRecord(), ...data }),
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
    return new MemberService(
      prisma.prisma as unknown as PrismaService,
      {} as AccountProvisioningService,
      {} as TeamService,
      {} as MailService,
      createSubscriptionStub(),
    );
  }

  it('filters a Team Member list on both the page and the count', async () => {
    const prisma = createListPrisma();
    const service = createListService(prisma);
    const viewer = createViewer(UserRole.ADMIN);
    const expectedWhere = buildMemberListWhere(viewer, TEAM_PUBLIC_ID);

    await expect(
      service.listMembers(viewer, {
        page: 2,
        limit: 5,
        teamId: TEAM_PUBLIC_ID,
      }),
    ).resolves.toMatchObject({ meta: { page: 2, limit: 5, total: 1 } });

    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expectedWhere,
        skip: 5,
        take: 5,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(prisma.user.count).toHaveBeenCalledWith({ where: expectedWhere });
  });

  it('keeps the unscoped Member list unchanged when no Team is requested', async () => {
    const prisma = createListPrisma();
    const service = createListService(prisma);
    const viewer = createViewer(UserRole.ADMIN);

    await service.listMembers(viewer, { page: 1, limit: 20 });

    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: buildMemberScopeWhere(viewer),
        skip: 0,
        take: 20,
      }),
    );
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: buildMemberScopeWhere(viewer),
    });
  });

  it('sends a password-free Welcome after required Activity succeeds', async () => {
    const member = {
      id: 'member-a',
      publicId: 'member-a',
      name: 'Member A',
      email: 'member-a@example.com',
      employeeId: null,
      designation: null,
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const prisma = {
      $transaction: jestApi.fn(
        (
          callback: (tx: {
            activityLog: { create: () => Promise<unknown> };
          }) => Promise<unknown>,
        ) =>
          callback({
            activityLog: {
              create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
            },
          }),
      ),
    };
    const provisioner = {
      provisionAccount: jestApi.fn().mockResolvedValue(member),
    };
    const mailService = {
      sendWelcomeUserEmail: jestApi.fn().mockResolvedValue(undefined),
    };
    const service = new MemberService(
      prisma as unknown as PrismaService,
      provisioner as unknown as AccountProvisioningService,
      {} as TeamService,
      mailService as unknown as MailService,
      createSubscriptionStub(),
    );

    await service.createMember(createViewer(UserRole.SUPER_ADMIN), {
      name: member.name,
      email: member.email,
      initialPassword: 'super-secret-1',
    });

    expect(mailService.sendWelcomeUserEmail).toHaveBeenCalledWith({
      userId: member.id,
      recipientName: member.name,
      accountEmail: member.email,
      role: 'MEMBER',
    });
  });

  it('keeps the created Member when Welcome delivery fails', async () => {
    const member = {
      id: 'member-a',
      publicId: 'member-a',
      name: 'Member A',
      email: 'member-a@example.com',
      employeeId: null,
      designation: null,
      role: UserRole.MEMBER,
      status: UserStatus.ACTIVE,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const prisma = {
      $transaction: jestApi.fn(
        (
          callback: (tx: {
            activityLog: { create: () => Promise<unknown> };
          }) => Promise<unknown>,
        ) =>
          callback({
            activityLog: {
              create: jestApi.fn().mockResolvedValue({ id: 'activity-a' }),
            },
          }),
      ),
    };
    const provisioner = {
      provisionAccount: jestApi.fn().mockResolvedValue(member),
      cleanupCreatedUser: jestApi.fn(),
    };
    const mailService = {
      sendWelcomeUserEmail: jestApi
        .fn()
        .mockRejectedValue(new Error('Delivery failed.')),
    };
    const service = new MemberService(
      prisma as unknown as PrismaService,
      provisioner as unknown as AccountProvisioningService,
      {} as TeamService,
      mailService as unknown as MailService,
      createSubscriptionStub(),
    );

    await expect(
      service.createMember(createViewer(UserRole.SUPER_ADMIN), {
        name: member.name,
        email: member.email,
        initialPassword: 'super-secret-1',
      }),
    ).resolves.toMatchObject({ id: member.publicId, email: member.email });

    expect(provisioner.cleanupCreatedUser).not.toHaveBeenCalled();
  });

  it('rejects Admin attempts to edit employeeId', async () => {
    const service = new MemberService(
      {} as PrismaService,
      {} as AccountProvisioningService,
      {} as TeamService,
      {} as MailService,
      createSubscriptionStub(),
    );

    try {
      await service.updateMember(createViewer(UserRole.ADMIN), 'member-a', {
        employeeId: 'M-2',
      });
      throw new Error('Expected update to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.FORBIDDEN,
        code: APP_ERROR_CODE.FORBIDDEN,
      });
    }
  });

  it('uses privacy-safe MEMBER_NOT_FOUND for absent or out-of-scope members', async () => {
    const prisma = {
      user: {
        findFirst: jestApi.fn().mockResolvedValue(null),
      },
    };
    const service = new MemberService(
      prisma as unknown as PrismaService,
      {} as AccountProvisioningService,
      {} as TeamService,
      {} as MailService,
      createSubscriptionStub(),
    );

    try {
      await service.getMember(createViewer(UserRole.ADMIN), 'member-b');
      throw new Error('Expected lookup to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.NOT_FOUND,
        code: USER_MANAGEMENT_ERROR_CODE.MEMBER_NOT_FOUND,
      });
    }
  });

  it('re-authorizes a Member update inside one serializable transaction', async () => {
    const test = createUpdatePrisma();
    const service = createUpdateService(test);
    const viewer = createViewer(UserRole.ADMIN);

    await expect(
      service.updateMember(viewer, 'member-a', { name: 'Updated name' }),
    ).resolves.toMatchObject({ id: 'member-a', name: 'Updated name' });

    expect(test.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
    expect(test.tx.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { publicId: 'member-a', ...buildManagedMemberWhere(viewer) },
      }),
    );
    expect(test.tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'member-a' },
        data: { name: 'Updated name' },
      }),
    );
    expect(test.tx.activityLog.create).toHaveBeenCalledTimes(1);
  });

  it('returns an unchanged Member without a write or Activity row', async () => {
    const test = createUpdatePrisma();
    const service = createUpdateService(test);

    await expect(
      service.updateMember(createViewer(UserRole.ADMIN), 'member-a', {
        name: 'Member A',
      }),
    ).resolves.toMatchObject({ id: 'member-a', name: 'Member A' });

    expect(test.tx.user.update).not.toHaveBeenCalled();
    expect(test.tx.activityLog.create).not.toHaveBeenCalled();
  });

  it('denies a Member update when live Team authority is gone', async () => {
    const test = createUpdatePrisma({ member: null });
    const service = createUpdateService(test);

    try {
      await service.updateMember(createViewer(UserRole.ADMIN), 'member-a', {
        name: 'Nope',
      });
      throw new Error('Expected update to fail.');
    } catch (error) {
      expectAppException(error, {
        status: HttpStatus.NOT_FOUND,
        code: USER_MANAGEMENT_ERROR_CODE.MEMBER_NOT_FOUND,
      });
    }

    expect(test.tx.user.update).not.toHaveBeenCalled();
    expect(test.tx.activityLog.create).not.toHaveBeenCalled();
  });
});
