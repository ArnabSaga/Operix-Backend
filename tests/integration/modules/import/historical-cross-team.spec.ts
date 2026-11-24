import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { utils, write } from 'xlsx';

import { PrismaClient } from '../../../../generated/prisma/client';
import { UserRole, UserStatus } from '../../../../generated/prisma/enums';
import type { PrismaService } from '../../../../src/database/prisma.service';
import { ProfileRecognizer } from '../../../../src/modules/import/analyzers/profile-recognizer';
import { IMPORT_TYPE } from '../../../../src/modules/import/import.constant';
import { ImportErrorReportService } from '../../../../src/modules/import/import-error-report.service';
import { ImportService } from '../../../../src/modules/import/import.service';
import { ImportProfileRegistry } from '../../../../src/modules/import/profiles/import-profile.registry';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { SheetJsSpreadsheetAdapter } from '../../../../src/shared/spreadsheet/adapters/sheetjs-spreadsheet.adapter';
import { SPREADSHEET_MIME_TYPE } from '../../../../src/shared/spreadsheet/spreadsheet.constant';
import { SpreadsheetService } from '../../../../src/shared/spreadsheet/spreadsheet.service';

interface Fixture {
  prefix: string;
  superAdminId: string;
  adminAId: string;
  adminBId: string;
  memberB1Id: string;
  teamAId: string;
  teamAPublicId: string;
  teamBId: string;
  referenceCode: string;
  userIds: string[];
}

describe('historical Task cross-Team import', () => {
  let pool: Pool | undefined;
  let prisma: PrismaClient | undefined;
  let fixture: Fixture | undefined;
  let service: ImportService | undefined;

  beforeAll(async () => {
    const testPool = new Pool({ connectionString: getTestDatabaseUrl() });
    pool = testPool;
    prisma = new PrismaClient({ adapter: new PrismaPg(testPool) });
    await cleanupFixtures(prisma);
  }, 60_000);

  beforeEach(async () => {
    const client = requirePrisma(prisma);
    fixture = await createFixture(client);
    const spreadsheet = new SpreadsheetService(new SheetJsSpreadsheetAdapter());
    service = new ImportService(
      client as unknown as PrismaService,
      spreadsheet,
      new ProfileRecognizer(new ImportProfileRegistry()),
      new ImportErrorReportService(spreadsheet),
    );
  }, 60_000);

  afterEach(async () => {
    if (!prisma) return;
    await cleanupFixtures(prisma);
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pool?.end();
  }, 60_000);

  it('warns on preview without writing anything', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);
    const before = await counts(client, testFixture);

    const preview = await importService.preview(
      superAdminViewer(testFixture),
      IMPORT_TYPE.HISTORICAL_TASK,
      workbook(testFixture),
    );

    const warning = preview.issues.find(
      (issue) => issue.code === 'HISTORICAL_TEAM_MEMBERSHIP_CONFLICT',
    );
    expect(warning).toMatchObject({
      severity: 'WARNING',
      field: 'teamId',
      sourceValue: testFixture.teamAPublicId,
    });
    expect(preview.canImport).toBe(true);
    expect(preview.summary).toMatchObject({
      candidateRows: 1,
      warningCount: 1,
    });
    expect(await counts(client, testFixture)).toEqual(before);
  }, 60_000);

  it('blocks execution without acknowledgement and writes nothing', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);
    const before = await counts(client, testFixture);

    const error = await captureRejection(
      importService.importHistoricalTasks(
        superAdminViewer(testFixture),
        workbook(testFixture),
      ),
    );

    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'IMPORT_EXECUTION_BLOCKED',
      details: {
        code: 'HISTORICAL_TEAM_MEMBERSHIP_CONFLICT',
        rowCount: 1,
        sourceRows: [2],
      },
    });
    expect(await counts(client, testFixture)).toEqual(before);
  }, 60_000);

  it('imports with acknowledgement and keeps the source Team', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);

    const result = await importService.importHistoricalTasks(
      superAdminViewer(testFixture),
      workbook(testFixture),
      { acknowledgeCrossTeamHistory: true },
    );

    expect(result.summary).toMatchObject({ importedRows: 1 });
    const task = await client.task.findUniqueOrThrow({
      where: { referenceCode: testFixture.referenceCode },
      select: {
        teamId: true,
        createdById: true,
        assignments: {
          where: { unassignedAt: null },
          select: { responsibleUserId: true },
        },
        statusHistory: { select: { toStatus: true } },
      },
    });
    expect(task.teamId).toBe(testFixture.teamAId);
    expect(task.createdById).toBe(testFixture.adminAId);
    expect(task.assignments).toEqual([
      { responsibleUserId: testFixture.memberB1Id },
    ]);
    expect(task.statusHistory).toHaveLength(1);

    const activity = await client.activityLog.findFirstOrThrow({
      where: {
        action: 'HISTORICAL_TASKS_IMPORTED',
        actorId: testFixture.superAdminId,
      },
      select: { metadata: true },
    });
    expect(activity.metadata).toEqual({
      mappingProfile: 'HISTORICAL_TASK_LEGACY_V1',
      sourceRows: 1,
      importedRows: 1,
      alreadyPresentRows: 0,
      crossTeamRows: 1,
    });
  }, 60_000);

  it('revalidates membership when it changed after the preview', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);

    await importService.preview(
      superAdminViewer(testFixture),
      IMPORT_TYPE.HISTORICAL_TASK,
      workbook(testFixture),
    );

    await client.teamMember.update({
      where: { memberId: testFixture.memberB1Id },
      data: { teamId: testFixture.teamAId },
    });

    const reconciled = await importService.preview(
      superAdminViewer(testFixture),
      IMPORT_TYPE.HISTORICAL_TASK,
      workbook(testFixture),
    );
    expect(
      reconciled.issues.some(
        (issue) => issue.code === 'HISTORICAL_TEAM_MEMBERSHIP_CONFLICT',
      ),
    ).toBe(false);

    const result = await importService.importHistoricalTasks(
      superAdminViewer(testFixture),
      workbook(testFixture),
    );
    expect(result.summary).toMatchObject({ importedRows: 1 });

    await client.teamMember.update({
      where: { memberId: testFixture.memberB1Id },
      data: { teamId: testFixture.teamBId },
    });
  }, 60_000);

  it('cannot bypass the gate by replaying a stale preview', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);

    await client.teamMember.update({
      where: { memberId: testFixture.memberB1Id },
      data: { teamId: testFixture.teamAId },
    });
    const matchingPreview = await importService.preview(
      superAdminViewer(testFixture),
      IMPORT_TYPE.HISTORICAL_TASK,
      workbook(testFixture),
    );
    expect(matchingPreview.summary.warningCount).toBe(0);

    await client.teamMember.update({
      where: { memberId: testFixture.memberB1Id },
      data: { teamId: testFixture.teamBId },
    });

    const error = await captureRejection(
      importService.importHistoricalTasks(
        superAdminViewer(testFixture),
        workbook(testFixture),
      ),
    );
    expect(error.getStatus()).toBe(409);
    expect(
      await client.task.count({
        where: { referenceCode: testFixture.referenceCode },
      }),
    ).toBe(0);
  }, 60_000);

  it('treats an exact rerun as a no-op after an acknowledged import', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);

    await importService.importHistoricalTasks(
      superAdminViewer(testFixture),
      workbook(testFixture),
      { acknowledgeCrossTeamHistory: true },
    );
    const afterFirst = await counts(client, testFixture);

    const rerun = await importService.importHistoricalTasks(
      superAdminViewer(testFixture),
      workbook(testFixture),
    );

    expect(rerun.summary).toMatchObject({
      importedRows: 0,
      alreadyPresentRows: 1,
    });
    expect(await counts(client, testFixture)).toEqual(afterFirst);
    expect(
      await client.activityLog.count({
        where: {
          action: 'HISTORICAL_TASKS_IMPORTED',
          actorId: testFixture.superAdminId,
        },
      }),
    ).toBe(1);
  }, 60_000);

  it('rejects an Admin operator without writing anything', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);
    const before = await counts(client, testFixture);

    const error = await captureRejection(
      importService.importHistoricalTasks(
        adminViewer(testFixture),
        workbook(testFixture),
        { acknowledgeCrossTeamHistory: true },
      ),
    );

    expect(error.getStatus()).toBe(403);
    expect(await counts(client, testFixture)).toEqual(before);
  }, 60_000);

  it('imports the workbook only once when two executions race', async () => {
    const client = requirePrisma(prisma);
    const testFixture = requireFixture(fixture);
    const importService = requireService(service);

    const results = await Promise.allSettled([
      importService.importHistoricalTasks(
        superAdminViewer(testFixture),
        workbook(testFixture),
        { acknowledgeCrossTeamHistory: true },
      ),
      importService.importHistoricalTasks(
        superAdminViewer(testFixture),
        workbook(testFixture),
        { acknowledgeCrossTeamHistory: true },
      ),
    ]);

    expect(
      await client.task.count({
        where: { referenceCode: testFixture.referenceCode },
      }),
    ).toBe(1);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
  }, 60_000);
});

function workbook(testFixture: Fixture): Express.Multer.File {
  const workbookDocument = utils.book_new();
  utils.book_append_sheet(
    workbookDocument,
    utils.aoa_to_sheet([
      [
        'Task Reference',
        'Title',
        'Status',
        'Team ID',
        'Member Employee ID',
        'Created By Email',
        'Assigned By Email',
        'Created At',
        'Assigned At',
        'Started At',
        'Completed At',
      ],
      [
        testFixture.referenceCode,
        'Cross Team historical Task',
        'COMPLETED',
        testFixture.teamAPublicId,
        'EMP-CROSS-1',
        `${testFixture.adminAId}@operix.test`,
        `${testFixture.adminAId}@operix.test`,
        '2026-08-18T08:00:00Z',
        '2026-08-18T09:00:00Z',
        '2026-08-18T10:00:00Z',
        '2026-08-20T10:00:00Z',
      ],
    ]),
    'Tasks',
  );
  const buffer = write(workbookDocument, {
    type: 'buffer',
    bookType: 'xlsx',
  }) as Buffer;

  return {
    fieldname: 'file',
    originalname: 'historical.xlsx',
    encoding: '7bit',
    mimetype: SPREADSHEET_MIME_TYPE,
    size: buffer.length,
    buffer,
    stream: null as never,
    destination: '',
    filename: '',
    path: '',
  };
}

async function counts(
  client: PrismaClient,
  testFixture: Fixture,
): Promise<Record<string, number>> {
  const userIds = testFixture.userIds;
  const [tasks, assignments, history, activity] = await Promise.all([
    client.task.count({ where: { createdById: { in: userIds } } }),
    client.taskAssignment.count({
      where: { task: { createdById: { in: userIds } } },
    }),
    client.taskStatusHistory.count({
      where: { task: { createdById: { in: userIds } } },
    }),
    client.activityLog.count({ where: { actorId: { in: userIds } } }),
  ]);

  return { tasks, assignments, history, activity };
}

async function captureRejection(
  operation: Promise<unknown>,
): Promise<{ getStatus: () => number; getResponse: () => unknown }> {
  const error = await operation.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!error || typeof error !== 'object') {
    throw new Error('Expected the operation to reject with an exception.');
  }
  return error as { getStatus: () => number; getResponse: () => unknown };
}

function superAdminViewer(fixtureValue: Fixture): OperixViewer {
  return {
    userId: fixtureValue.superAdminId,
    role: UserRole.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

function adminViewer(fixtureValue: Fixture): OperixViewer {
  return {
    userId: fixtureValue.adminAId,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
    scope: { type: 'ADMIN', teamIds: [fixtureValue.teamAId] },
  };
}

async function createFixture(client: PrismaClient): Promise<Fixture> {
  const prefix = `historical-cross-team-${randomUUID()}`;
  const superAdminId = `${prefix}-super-admin`;
  const adminAId = `${prefix}-admin-a`;
  const adminBId = `${prefix}-admin-b`;
  const memberB1Id = `${prefix}-member-b1`;
  const userIds = [superAdminId, adminAId, adminBId, memberB1Id];

  await client.user.createMany({
    data: [
      user(superAdminId, UserRole.SUPER_ADMIN),
      user(adminAId, UserRole.ADMIN),
      user(adminBId, UserRole.ADMIN),
      user(memberB1Id, UserRole.MEMBER),
    ],
  });
  await client.user.update({
    where: { id: memberB1Id },
    data: { employeeId: 'EMP-CROSS-1' },
  });

  const teamA = await client.team.create({
    data: {
      id: `${prefix}-team-a`,
      name: `Historical A ${prefix}`,
      adminId: adminAId,
    },
    select: { id: true, publicId: true },
  });
  const teamB = await client.team.create({
    data: {
      id: `${prefix}-team-b`,
      name: `Historical B ${prefix}`,
      adminId: adminBId,
      members: { create: [{ memberId: memberB1Id }] },
    },
    select: { id: true },
  });

  return {
    prefix,
    superAdminId,
    adminAId,
    adminBId,
    memberB1Id,
    teamAId: teamA.id,
    teamAPublicId: teamA.publicId,
    teamBId: teamB.id,
    referenceCode: `${prefix}-TASK-001`,
    userIds,
  };
}

function user(id: string, role: UserRole) {
  return {
    id,
    name: id,
    email: `${id}@operix.test`,
    role,
    status: UserStatus.ACTIVE,
  };
}

async function cleanupFixtures(client: PrismaClient): Promise<void> {
  const users = await client.user.findMany({
    where: { id: { startsWith: 'historical-cross-team-' } },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);
  if (userIds.length === 0) return;

  const teams = await client.team.findMany({
    where: { adminId: { in: userIds } },
    select: { id: true },
  });
  const teamIds = teams.map(({ id }) => id);
  const tasks = await client.task.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const taskIds = tasks.map(({ id }) => id);

  await client.activityLog.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { entityId: { in: taskIds } }],
    },
  });
  await client.notification.deleteMany({
    where: {
      OR: [{ actorId: { in: userIds } }, { receiverId: { in: userIds } }],
    },
  });
  await client.task.deleteMany({ where: { id: { in: taskIds } } });
  await client.teamMember.deleteMany({
    where: {
      OR: [{ memberId: { in: userIds } }, { teamId: { in: teamIds } }],
    },
  });
  await client.team.deleteMany({ where: { id: { in: teamIds } } });
  await client.user.deleteMany({ where: { id: { in: userIds } } });
}

function requirePrisma(value: PrismaClient | undefined): PrismaClient {
  if (!value) throw new Error('Prisma test client was not initialized');
  return value;
}

function requireFixture(value: Fixture | undefined): Fixture {
  if (!value) throw new Error('Cross-Team fixture was not initialized');
  return value;
}

function requireService(value: ImportService | undefined): ImportService {
  if (!value) throw new Error('ImportService was not initialized');
  return value;
}
