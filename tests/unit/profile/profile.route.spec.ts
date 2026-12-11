import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { UserRole, UserStatus } from '../../../generated/prisma/enums.js';
import { OperixAuthService } from '../../../src/modules/auth/auth.service.js';
import { ProfileController } from '../../../src/modules/profile/profile.controller.js';
import { ProfileService } from '../../../src/modules/profile/profile.service.js';
import { AccountStatusGuard } from '../../../src/shared/auth/account-status.guard.js';
import { OperixRoleGuard } from '../../../src/shared/auth/operix-role.guard.js';
import { ViewerContextGuard } from '../../../src/shared/auth/viewer-context.guard.js';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant.js';
import { GlobalExceptionFilter } from '../../../src/shared/filters/global-exception.filter.js';

const jestApi = import.meta.jest;

const SAFE_PROFILE = {
  id: 'public-user-id',
  name: 'Member A',
  email: 'member-a@operix.test',
  emailVerified: true,
  image: null,
  employeeId: 'EMP-0001',
  designation: 'Reviewer',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  passwordSetupRequired: false,
  team: null,
  administeredTeams: [],
  editableFields: ['name', 'designation'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

function viewer(role: UserRole, status: UserStatus): OperixViewer {
  return {
    userId: `private-${role}`,
    role,
    status,
    scope:
      role === UserRole.SUPER_ADMIN
        ? { type: 'GLOBAL' }
        : role === UserRole.ADMIN
          ? { type: 'ADMIN', teamIds: [] }
          : { type: 'MEMBER', teamId: null },
  };
}

describe('Profile route authorization (in-memory, no database)', () => {
  let app: INestApplication | undefined;
  let currentViewer: OperixViewer | null;
  const getProfile = jestApi.fn().mockResolvedValue(SAFE_PROFILE);
  const updateProfile = jestApi.fn().mockResolvedValue(SAFE_PROFILE);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProfileController],
      providers: [
        Reflector,
        AccountStatusGuard,
        OperixRoleGuard,
        ViewerContextGuard,
        {
          provide: OperixAuthService,
          useValue: {
            getViewer: jestApi.fn(() => Promise.resolve(currentViewer)),
          },
        },
        {
          provide: ProfileService,
          useValue: { getProfile, updateProfile },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.use(
      (req: { user?: { id: string } }, _res: unknown, next: () => void) => {
        if (currentViewer) req.user = { id: currentViewer.userId };
        next();
      },
    );
    await app.init();
  });

  beforeEach(() => {
    getProfile.mockClear();
    updateProfile.mockClear();
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each([
    ['unauthenticated', null, 401, APP_ERROR_CODE.AUTH_REQUIRED],
    [
      'inactive account',
      viewer(UserRole.MEMBER, UserStatus.INACTIVE),
      403,
      APP_ERROR_CODE.ACCOUNT_INACTIVE,
    ],
    [
      'suspended account',
      viewer(UserRole.ADMIN, UserStatus.SUSPENDED),
      403,
      APP_ERROR_CODE.ACCOUNT_SUSPENDED,
    ],
  ])(
    'rejects a %s read before the service runs',
    async (_name, identity, status, code) => {
      currentViewer = identity;

      await request(getServer(app))
        .get('/profile')
        .expect(status)
        .expect((response) => {
          expect(response.body).toMatchObject({ success: false, code });
        });

      expect(getProfile).not.toHaveBeenCalled();
    },
  );

  it.each([[UserRole.SUPER_ADMIN], [UserRole.ADMIN], [UserRole.MEMBER]])(
    'lets an active %s read only their own profile',
    async (role) => {
      currentViewer = viewer(role, UserStatus.ACTIVE);

      await request(getServer(app)).get('/profile').expect(200);

      expect(getProfile).toHaveBeenCalledTimes(1);
      expect(getProfile).toHaveBeenCalledWith(currentViewer);
    },
  );

  it('rejects an unauthenticated update before the service runs', async () => {
    currentViewer = null;

    await request(getServer(app))
      .patch('/profile')
      .send({ name: 'Anonymous' })
      .expect(401)
      .expect((response) => {
        expect(response.body).toMatchObject({
          success: false,
          code: APP_ERROR_CODE.AUTH_REQUIRED,
        });
      });

    expect(updateProfile).not.toHaveBeenCalled();
  });

  it('has no subject route, so another user cannot be addressed', async () => {
    currentViewer = viewer(UserRole.SUPER_ADMIN, UserStatus.ACTIVE);

    await request(getServer(app))
      .get('/profile/0b0f1d2c-3a4b-4c5d-8e9f-001122334455')
      .expect(404);

    expect(getProfile).not.toHaveBeenCalled();
  });

  it('updates the caller own permitted fields', async () => {
    currentViewer = viewer(UserRole.MEMBER, UserStatus.ACTIVE);

    await request(getServer(app))
      .patch('/profile')
      .send({ name: 'Renamed Member', designation: null })
      .expect(200);

    expect(updateProfile).toHaveBeenCalledTimes(1);
    expect(updateProfile).toHaveBeenCalledWith(currentViewer, {
      name: 'Renamed Member',
      designation: null,
    });
  });

  it.each([
    ['role', { role: 'SUPER_ADMIN' }],
    ['status', { status: 'SUSPENDED' }],
    ['employeeId', { employeeId: 'EMP-9999' }],
    ['email', { email: 'attacker@operix.test' }],
    ['teamId', { teamId: '0b0f1d2c-3a4b-4c5d-8e9f-001122334455' }],
    ['password', { password: 'attacker-password' }],
    ['mixed body', { name: 'Renamed', role: 'SUPER_ADMIN' }],
  ])(
    'rejects a restricted %s property with 400 and no write',
    async (_name, body) => {
      currentViewer = viewer(UserRole.MEMBER, UserStatus.ACTIVE);

      await request(getServer(app))
        .patch('/profile')
        .send(body)
        .expect(400)
        .expect((response) => {
          expect(response.body).toMatchObject({
            success: false,
            code: APP_ERROR_CODE.VALIDATION_ERROR,
          });
        });

      expect(updateProfile).not.toHaveBeenCalled();
    },
  );
});

function getServer(application: INestApplication | undefined) {
  if (!application) throw new Error('Test application was not initialized');
  return application.getHttpServer() as Parameters<typeof request>[0];
}
