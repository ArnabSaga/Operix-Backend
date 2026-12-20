import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { UserRole, UserStatus } from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { createTestApplication } from '../../../support/server/create-test-application';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(60_000);

interface Fixture {
  teamAPublicId: string;
  teamBPublicId: string;
  missingTeamPublicId: string;
  memberA1PublicId: string;
  memberA2PublicId: string;
  memberB1PublicId: string;
}

/**
 * Stage A4 — `GET /members?teamId=`.
 *
 * The Team filter is additive to the viewer Member scope, so these cases cover
 * the eligible list, the foreign Team (empty, no leak), the excluded ineligible
 * Member, pagination, the unchanged unscoped list, and UUID validation.
 */
describe('Team scoped Member listing', () => {
  let app: NestExpressApplication | undefined;
  let prisma: PrismaService | undefined;
  let superAdminAgent: SessionClient | undefined;
  let adminAAgent: SessionClient | undefined;
  let adminBAgent: SessionClient | undefined;
  let memberAgent: SessionClient | undefined;
  let fixture: Fixture | undefined;

  const runId = randomUUID();
  const password = 'integration-password';
  const emails = {
    superAdmin: `member-filter-chief-${runId}@operix.test`,
    adminA: `member-filter-admin-a-${runId}@operix.test`,
    adminB: `member-filter-admin-b-${runId}@operix.test`,
    memberA1: `member-filter-a1-${runId}@operix.test`,
    memberA2: `member-filter-a2-${runId}@operix.test`,
    memberB1: `member-filter-b1-${runId}@operix.test`,
  };

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
    process.env.NODE_ENV = 'test';
    process.env.PORT = '3000';
    process.env.DATABASE_URL = databaseUrl;
    process.env.FRONTEND_URL = 'http://localhost:3001';
    process.env.SWAGGER_ENABLED = 'false';
    process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-for-auth';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';

    const client = new PrismaService(
      new ConfigService({
        database: {
          url: databaseUrl,
        },
      }),
    );
    prisma = client;

    const seedAuth = createOperixSeedAuth({
      prisma: client,
      baseUrl: process.env.BETTER_AUTH_URL,
      secret: process.env.BETTER_AUTH_SECRET,
    });

    for (const email of [
      emails.superAdmin,
      emails.adminA,
      emails.adminB,
      emails.memberA1,
    ]) {
      await seedAuth.api.signUpEmail({
        body: { email, password, name: `Member filter ${email}` },
      });
    }

    await client.user.update({
      where: { email: emails.superAdmin },
      data: { role: UserRole.SUPER_ADMIN, status: UserStatus.ACTIVE },
    });
    await client.user.update({
      where: { email: emails.adminA },
      data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
    });
    await client.user.update({
      where: { email: emails.adminB },
      data: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
    });
    await client.user.update({
      where: { email: emails.memberA1 },
      data: { role: UserRole.MEMBER, status: UserStatus.ACTIVE },
    });

    const [adminA] = await Promise.all([
      client.user.findUniqueOrThrow({ where: { email: emails.adminA } }),
      client.user.findUniqueOrThrow({ where: { email: emails.adminB } }),
    ]);
    const adminB = await client.user.findUniqueOrThrow({
      where: { email: emails.adminB },
    });

    const members = await Promise.all([
      client.user.findUniqueOrThrow({ where: { email: emails.memberA1 } }),
      client.user.create({
        data: {
          id: randomUUID(),
          name: 'Member A2',
          email: emails.memberA2,
          role: UserRole.MEMBER,
          status: UserStatus.SUSPENDED,
        },
      }),
      client.user.create({
        data: {
          id: randomUUID(),
          name: 'Member B1',
          email: emails.memberB1,
          role: UserRole.MEMBER,
          status: UserStatus.ACTIVE,
        },
      }),
    ]);
    const [memberA1, memberA2, memberB1] = members;

    const teamA = await client.team.create({
      data: {
        name: `Member filter A ${runId}`,
        adminId: adminA.id,
        members: {
          create: [{ memberId: memberA1.id }, { memberId: memberA2.id }],
        },
      },
    });
    const teamB = await client.team.create({
      data: {
        name: `Member filter B ${runId}`,
        adminId: adminB.id,
        members: { create: [{ memberId: memberB1.id }] },
      },
    });

    fixture = {
      teamAPublicId: teamA.publicId,
      teamBPublicId: teamB.publicId,
      missingTeamPublicId: randomUUID(),
      memberA1PublicId: memberA1.publicId,
      memberA2PublicId: memberA2.publicId,
      memberB1PublicId: memberB1.publicId,
    };

    app = await createTestApplication();
    superAdminAgent = await signInAs(app.getHttpServer(), {
      email: emails.superAdmin,
      password,
    });
    adminAAgent = await signInAs(app.getHttpServer(), {
      email: emails.adminA,
      password,
    });
    adminBAgent = await signInAs(app.getHttpServer(), {
      email: emails.adminB,
      password,
    });
    memberAgent = await signInAs(app.getHttpServer(), {
      email: emails.memberA1,
      password,
    });
  }, 120_000);

  afterAll(async () => {
    await app?.close();

    if (prisma) {
      const runUsers = await prisma.user.findMany({
        where: { email: { endsWith: `-${runId}@operix.test` } },
        select: { id: true },
      });
      const runUserIds = runUsers.map((user) => user.id);

      await prisma.teamMember.deleteMany({
        where: {
          OR: [
            { memberId: { in: runUserIds } },
            { team: { adminId: { in: runUserIds } } },
          ],
        },
      });
      await prisma.team.deleteMany({ where: { adminId: { in: runUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: runUserIds } } });
      await prisma.onModuleDestroy();
    }
  }, 60_000);

  it('returns only the eligible active Members of the requested Team', async () => {
    const testFixture = requireFixture(fixture);
    const body = await listMembers(getAgent(adminAAgent), {
      teamId: testFixture.teamAPublicId,
    });

    expect(body.data.map((member) => member.id)).toEqual([
      testFixture.memberA1PublicId,
    ]);
    expect(body.meta).toMatchObject({ total: 1, totalPages: 1 });
  });

  it('never exposes a foreign Team, its Members, or its metadata', async () => {
    const testFixture = requireFixture(fixture);

    const fromA = await listMembers(getAgent(adminAAgent), {
      teamId: testFixture.teamBPublicId,
    });
    expect(fromA.data).toEqual([]);
    expect(fromA.meta).toMatchObject({ total: 0, page: 1 });

    const fromB = await listMembers(getAgent(adminBAgent), {
      teamId: testFixture.teamAPublicId,
    });
    expect(fromB.data).toEqual([]);
    expect(fromB.meta.total).toBe(0);
  });

  it('returns an empty page for a Team that does not exist', async () => {
    const testFixture = requireFixture(fixture);
    const body = await listMembers(getAgent(adminAAgent), {
      teamId: testFixture.missingTeamPublicId,
    });

    expect(body.data).toEqual([]);
    expect(body.meta.total).toBe(0);
  });

  it('applies the same Team filter for a Super Admin', async () => {
    const testFixture = requireFixture(fixture);
    const body = await listMembers(getAgent(superAdminAgent), {
      teamId: testFixture.teamAPublicId,
    });

    expect(body.data.map((member) => member.id)).toEqual([
      testFixture.memberA1PublicId,
    ]);
  });

  it('keeps the unscoped Member list, including suspended Members, unchanged', async () => {
    const testFixture = requireFixture(fixture);
    const body = await listMembers(getAgent(adminAAgent), {});

    const ids = body.data.map((member) => member.id);
    expect(ids).toContain(testFixture.memberA1PublicId);
    expect(ids).toContain(testFixture.memberA2PublicId);
    expect(ids).not.toContain(testFixture.memberB1PublicId);
  });

  it('paginates the filtered list consistently', async () => {
    const testFixture = requireFixture(fixture);

    const firstPage = await listMembers(getAgent(adminAAgent), {
      teamId: testFixture.teamAPublicId,
      page: 1,
      limit: 1,
    });
    expect(firstPage.meta).toMatchObject({ page: 1, limit: 1, total: 1 });

    const secondPage = await listMembers(getAgent(adminAAgent), {
      teamId: testFixture.teamAPublicId,
      page: 2,
      limit: 1,
    });
    expect(secondPage.data).toEqual([]);
    expect(secondPage.meta).toMatchObject({
      page: 2,
      limit: 1,
      total: 1,
    });
  });

  it('rejects a malformed Team identifier before reaching the service', async () => {
    await getAgent(adminAAgent)
      .get('/api/v1/members')
      .query({ teamId: 'not-a-uuid' })
      .expect(400);
  });

  it('keeps the Member role out of the management endpoint', async () => {
    await getAgent(memberAgent)
      .get('/api/v1/members')
      .query({ teamId: requireFixture(fixture).teamAPublicId })
      .expect(403);
  });
});

interface MemberListBody {
  data: { id: string }[];
  meta: { page: number; limit: number; total: number; totalPages: number };
}

/** Fetch a page and assert the 200 contract before inspecting the body. */
async function listMembers(
  agent: SessionClient,
  query: Record<string, string | number>,
): Promise<MemberListBody> {
  const response = await agent.get('/api/v1/members').query(query).expect(200);
  return response.body as MemberListBody;
}

function getAgent(agent: SessionClient | undefined): SessionClient {
  if (!agent) throw new Error('Session client was not initialized');
  return agent;
}

function requireFixture(value: Fixture | undefined): Fixture {
  if (!value) throw new Error('Member filter fixture was not initialized');
  return value;
}
