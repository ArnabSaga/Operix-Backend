import type { PrismaService } from '../../../src/database/prisma.service';
import type { createOperixSeedAuth } from '../../../src/modules/auth/auth.factory';
import { UserStatus, type UserRole } from '../../../generated/prisma/enums';
import { assertDisposableTestDatabase } from '../database/disposable-database-preflight';
import { getTestDatabaseUrl } from '../database/test-database-url';

export type SeedAuthClient = ReturnType<typeof createOperixSeedAuth>;

export interface SeededAccount {
  id: string;
  publicId: string;
  email: string;
  password: string;
}

export interface AccountSpec {
  role: UserRole;
  status?: UserStatus;
}

/**
 * Applies the full-app test bootstrap environment used by HTTP integration
 * suites. The disposable preflight runs first and fails closed before any env
 * value is mutated.
 */
export function configureWorkflowTestEnvironment(): string {
  assertDisposableTestDatabase(process.env);
  const databaseUrl = getTestDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.PORT = '3000';
  process.env.DATABASE_URL = databaseUrl;
  process.env.FRONTEND_URL = 'http://localhost:3001';
  process.env.FRONTEND_APP_URL = 'http://localhost:3001';
  process.env.SWAGGER_ENABLED = 'false';
  process.env.SMTP_ENABLED = 'false';
  process.env.FILE_STORAGE_ENABLED = 'false';
  process.env.AI_ENABLED = 'false';
  process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-for-auth';
  process.env.BETTER_AUTH_URL = 'http://localhost:3000';
  process.env.OPERIX_BUSINESS_TIMEZONE = 'Asia/Dhaka';
  process.env.CRON_SECRET = 'test-cron-secret-that-is-long-enough-for-r1';
  process.env.API_RATE_LIMIT_SECRET =
    'test-api-rate-limit-secret-long-enough-for-r1';
  process.env.REGISTRATION_RATE_LIMIT_SECRET =
    'test-registration-rate-secret-long-enough-for-r1';
  return databaseUrl;
}

export function workflowEmail(tag: string, label: string): string {
  return `r1-${label.toLowerCase()}-${tag}@operix.test`;
}

export async function seedWorkflowAccounts(
  prisma: PrismaService,
  seedAuth: SeedAuthClient,
  tag: string,
  accounts: Record<string, AccountSpec>,
  password = 'integration-password',
): Promise<Record<string, SeededAccount>> {
  const labels = Object.keys(accounts);
  await Promise.all(
    labels.map((label) =>
      seedAuth.api.signUpEmail({
        body: {
          email: workflowEmail(tag, label),
          password,
          name: `R1 ${label}`,
        },
      }),
    ),
  );

  const emails = labels.map((label) => workflowEmail(tag, label));
  const rows = await prisma.user.findMany({
    where: { email: { in: emails } },
    select: { id: true, publicId: true, email: true },
  });
  const byEmail = new Map(rows.map((row) => [row.email, row]));

  const result: Record<string, SeededAccount> = {};
  for (const label of labels) {
    const email = workflowEmail(tag, label);
    const row = byEmail.get(email);
    if (!row) throw new Error(`Seeded account missing for ${label}`);
    const spec = accounts[label];
    if (!spec) throw new Error(`Missing account specification for ${label}`);
    await prisma.user.update({
      where: { id: row.id },
      data: {
        role: spec.role,
        status: spec.status ?? UserStatus.ACTIVE,
      },
    });
    result[label] = {
      id: row.id,
      publicId: row.publicId,
      email,
      password,
    };
  }
  return result;
}

/**
 * Deletes every row created by one R1 fixture tag in dependency-safe order.
 * Notifications and activity rows authored by or targeting fixture entities are
 * removed so the shared disposable database stays clean between specs.
 */
export async function cleanupWorkflowFixtures(
  prisma: PrismaService,
  tag: string,
): Promise<void> {
  const suffix = `-${tag}@operix.test`;
  const users = await prisma.user.findMany({
    where: { email: { endsWith: suffix } },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);
  if (userIds.length === 0) return;

  const teams = await prisma.team.findMany({
    where: {
      OR: [{ adminId: { in: userIds } }, { name: { endsWith: `-${tag}` } }],
    },
    select: { id: true },
  });
  const teamIds = teams.map((team) => team.id);

  const tasks = await prisma.task.findMany({
    where: {
      OR: [
        { createdById: { in: userIds } },
        ...(teamIds.length > 0 ? [{ teamId: { in: teamIds } }] : []),
        { assignments: { some: { responsibleUserId: { in: userIds } } } },
      ],
    },
    select: { id: true },
  });
  const taskIds = tasks.map((task) => task.id);

  const submissions = await prisma.taskSubmission.findMany({
    where: {
      OR: [
        { submittedById: { in: userIds } },
        ...(taskIds.length > 0 ? [{ taskId: { in: taskIds } }] : []),
      ],
    },
    select: { id: true },
  });
  const submissionIds = submissions.map((submission) => submission.id);

  const batchRecurrences = await prisma.taskBatchRecurrence.findMany({
    where: { createdById: { in: userIds } },
    select: { id: true },
  });
  const batchRecurrenceIds = batchRecurrences.map(
    (recurrence) => recurrence.id,
  );

  const recurrences = await prisma.taskRecurrence.findMany({
    where: {
      OR: [
        { createdById: { in: userIds } },
        { defaultResponsibleUserId: { in: userIds } },
      ],
    },
    select: { id: true },
  });
  const recurrenceIds = recurrences.map((recurrence) => recurrence.id);

  const batches = await prisma.taskBatch.findMany({
    where: {
      OR: [
        { createdById: { in: userIds } },
        ...(batchRecurrenceIds.length > 0
          ? [{ recurrenceId: { in: batchRecurrenceIds } }]
          : []),
      ],
    },
    select: { id: true },
  });
  const batchIds = batches.map((batch) => batch.id);

  const promotionRequests = await prisma.adminPromotionRequest.findMany({
    where: {
      OR: [{ requesterId: { in: userIds } }, { reviewerId: { in: userIds } }],
    },
    select: { id: true },
  });
  const promotionRequestIds = promotionRequests.map((request) => request.id);

  const reports = await prisma.managementReport.findMany({
    where: {
      OR: [
        { adminId: { in: userIds } },
        ...(teamIds.length > 0 ? [{ teamId: { in: teamIds } }] : []),
      ],
    },
    select: { id: true, versions: { select: { id: true } } },
  });
  const reportIds = reports.map((report) => report.id);
  const reportVersionIds = reports.flatMap((report) =>
    report.versions.map((version) => version.id),
  );

  const entityIds = [
    ...taskIds,
    ...submissionIds,
    ...recurrenceIds,
    ...batchRecurrenceIds,
    ...batchIds,
    ...promotionRequestIds,
    ...reportIds,
  ];

  await prisma.adminPromotionRequest.deleteMany({
    where: { id: { in: promotionRequestIds } },
  });
  await prisma.managementReportReview.deleteMany({
    where: { reportVersionId: { in: reportVersionIds } },
  });
  await prisma.managementReportVersion.deleteMany({
    where: { reportId: { in: reportIds } },
  });
  await prisma.managementReport.deleteMany({
    where: { id: { in: reportIds } },
  });
  await prisma.notification.deleteMany({
    where: {
      OR: [
        { receiverId: { in: userIds } },
        { actorId: { in: userIds } },
        ...(entityIds.length > 0 ? [{ targetId: { in: entityIds } }] : []),
      ],
    },
  });
  await prisma.kpiTarget.deleteMany({
    where: {
      OR: [
        { editedById: { in: userIds } },
        ...(teamIds.length > 0 ? [{ teamId: { in: teamIds } }] : []),
      ],
    },
  });
  await prisma.kpiObjective.deleteMany({
    where: {
      OR: [
        { createdById: { in: userIds } },
        ...(teamIds.length > 0 ? [{ teamId: { in: teamIds } }] : []),
      ],
    },
  });
  if (teamIds.length > 0) {
    await prisma.teamRiskEpisode.deleteMany({
      where: { teamId: { in: teamIds } },
    });
  }
  await prisma.activityLog.deleteMany({
    where: {
      OR: [
        { actorId: { in: userIds } },
        ...(entityIds.length > 0 ? [{ entityId: { in: entityIds } }] : []),
      ],
    },
  });
  await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
  await prisma.taskBatch.deleteMany({ where: { id: { in: batchIds } } });
  await prisma.taskBatchRecurrence.deleteMany({
    where: { id: { in: batchRecurrenceIds } },
  });
  await prisma.taskRecurrence.deleteMany({
    where: { id: { in: recurrenceIds } },
  });
  await prisma.taskCategory.deleteMany({
    where: { name: { startsWith: `r1-${tag}` } },
  });
  await prisma.teamMember.deleteMany({
    where: {
      OR: [
        { memberId: { in: userIds } },
        ...(teamIds.length > 0 ? [{ teamId: { in: teamIds } }] : []),
      ],
    },
  });
  await prisma.team.deleteMany({ where: { id: { in: teamIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}

export function futureDate(offsetMs = 2 * 24 * 60 * 60 * 1000): string {
  return new Date(Date.now() + offsetMs).toISOString();
}
