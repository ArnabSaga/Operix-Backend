import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import { HttpStatus } from '@nestjs/common';
import {
  ChatChannelVisibility,
  ChatConversationType,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import type {
  AiGenerationRequest,
  AiGenerationResult,
} from '../../../../src/shared/ai/ai.interface';
import type { AiService } from '../../../../src/shared/ai/ai.service';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import { AppException } from '../../../../src/shared/errors/app.exception';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { assertDisposableTestDatabase } from '../../../support/database/disposable-database-preflight';
import { ChatAccessService } from '../../../../src/modules/connect/chat-access.service';
import { ChatChannelService } from '../../../../src/modules/connect/chat-channel.service';
import { ChatConversationService } from '../../../../src/modules/connect/chat-conversation.service';
import { ChatMessageService } from '../../../../src/modules/connect/chat-message.service';
import { ChatReadPositionService } from '../../../../src/modules/connect/chat-read-position.service';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import {
  CONNECT_SUMMARY_LAST_50_LIMITATION,
  CONNECT_SUMMARY_RANGE,
} from '../../../../src/modules/connect/connect-summary.constant';
import { ConnectSummaryCooldown } from '../../../../src/modules/connect/connect-summary-cooldown';
import { ConnectSummaryService } from '../../../../src/modules/connect/connect-summary.service';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createEventPublisherStub } from '../../../support/connect/event-publisher.stub';
import { createSubscriptionStub } from '../../../support/connect/subscription.stub';

interface TestUser {
  id: string;
  publicId: string;
  name: string;
  role: UserRole;
  status: UserStatus;
}

interface TestTeam {
  id: string;
  publicId: string;
  name: string;
}

const VALID_SUMMARY = JSON.stringify({
  summary: 'The conversation covers the batch report and its Friday deadline.',
  highlights: ['The batch report is due Friday.'],
  actionItems: [],
  limitations: [],
});

/**
 * CONNECT-AI1 integration coverage.
 *
 * Every claim is made against a real PostgreSQL database with a captured,
 * deterministic AI adapter. The adapter is the only mock: authorization,
 * message selection, read positions, timestamps and the fail-closed recheck are
 * all real. The suite runs only against an explicitly acknowledged disposable
 * database; shared Neon and `.env.test.local` are never contacted.
 */
describe('CONNECT-AI1 conversation summaries', () => {
  let prisma: PrismaService;
  let conversations: ChatConversationService;
  let messages: ChatMessageService;
  let readPositions: ChatReadPositionService;
  let channels: ChatChannelService;
  let summaries: ConnectSummaryService;
  let cooldown: ConnectSummaryCooldown;

  const userIds: string[] = [];
  const teamIds: string[] = [];
  const calls: AiGenerationRequest[] = [];
  let responder: (request: AiGenerationRequest) => Promise<AiGenerationResult>;

  beforeAll(() => {
    const databaseUrl = getTestDatabaseUrl();
    assertDisposableTestDatabase(process.env);

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    const access = new ChatAccessService();
    const publisher = createEventPublisherStub();

    conversations = new ChatConversationService(prisma, access, publisher);
    messages = new ChatMessageService(prisma, access, publisher);
    readPositions = new ChatReadPositionService(prisma, access, publisher);
    channels = new ChatChannelService(
      prisma,
      access,
      publisher,
      createSubscriptionStub(),
    );

    cooldown = new ConnectSummaryCooldown();
    const aiService = {
      assertEnabled: () => undefined,
      getTimeoutMs: () => 30_000,
      getProviderName: () => 'gemini',
      generate: (request: AiGenerationRequest) => {
        calls.push(request);
        return responder(request);
      },
    } as unknown as AiService;

    summaries = new ConnectSummaryService(prisma, access, aiService, cooldown);
  });

  beforeEach(() => {
    calls.length = 0;
    cooldown.reset();
    responder = () =>
      Promise.resolve({ text: VALID_SUMMARY, model: 'gemini-test' });
  });

  afterEach(async () => {
    if (userIds.length === 0) return;

    // Conversation deletion cascades messages, participants, read positions and
    // channels. Notifications cascade from receiver/actor and are still removed
    // explicitly because the receiver may be outside this test's user set.
    await prisma.chatConversation.deleteMany({
      where: { participants: { some: { userId: { in: userIds } } } },
    });
    await prisma.notification.deleteMany({
      where: {
        OR: [{ receiverId: { in: userIds } }, { actorId: { in: userIds } }],
      },
    });
    await prisma.teamMember.deleteMany({
      where: { memberId: { in: userIds } },
    });
    await prisma.team.deleteMany({ where: { id: { in: teamIds.splice(0) } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it('summarizes an authorized Direct Message for its Member', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'The batch report is due Friday.');
    await send(admin, conversation.id, 'Please include the deviation log.');
    await send(member, conversation.id, 'Understood, I will prepare it.');

    const result = await summaries.summarizeConversation(
      viewerFor(member, team.id),
      conversation.id,
      { range: CONNECT_SUMMARY_RANGE.LAST_50 },
    );

    expect(result).toMatchObject({
      conversationId: conversation.id,
      range: CONNECT_SUMMARY_RANGE.LAST_50,
      isEmpty: false,
      messages: { count: 3, truncated: false, firstSequence: '1' },
      summary:
        'The conversation covers the batch report and its Friday deadline.',
      meta: { provider: 'gemini', model: 'gemini-test', attempts: 1 },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.userPrompt).toContain('The batch report is due Friday.');
    expect(calls[0]?.userPrompt).toContain('I will prepare it.');
    expect(JSON.stringify(result)).not.toContain(conversation.internalId);
    expect(JSON.stringify(result)).not.toContain(member.id);
  });

  it('summarizes a channel for its Admin', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const channel = await channels.createChannel(viewerFor(admin), {
      name: 'Quality',
      description: 'Quality operations',
      visibility: ChatChannelVisibility.ORGANIZATION,
    });

    await send(admin, channel.id, 'The audit window opens next week.');
    await send(admin, channel.id, 'Prepare the deviation summary.');

    const result = await summaries.summarizeConversation(
      viewerFor(admin),
      channel.id,
      { range: CONNECT_SUMMARY_RANGE.TODAY },
    );

    expect(result.messages.count).toBe(2);
    expect(result.summary).not.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.userPrompt).toContain('"type":"CHANNEL"');
    expect(calls[0]?.userPrompt).toContain('"title":"Quality"');
  });

  it('denies a Super Admin an unrelated private Direct Message', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const outsider = await createUser(UserRole.SUPER_ADMIN);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'Confidential planning note.');

    await expect(
      summaries.summarizeConversation(viewerFor(outsider), conversation.id, {
        range: CONNECT_SUMMARY_RANGE.LAST_50,
      }),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
    });
    expect(calls).toHaveLength(0);
  });

  it('denies a Super Admin an unjoined private channel', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const outsider = await createUser(UserRole.SUPER_ADMIN);
    const channel = await channels.createChannel(viewerFor(admin), {
      name: 'Restricted',
      visibility: ChatChannelVisibility.PRIVATE,
    });

    await send(admin, channel.id, 'Private channel content.');

    await expect(
      summaries.summarizeConversation(viewerFor(outsider), channel.id, {
        range: CONNECT_SUMMARY_RANGE.LAST_50,
      }),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
    });
    expect(calls).toHaveLength(0);
  });

  it('revokes summary access immediately after a Team transfer', async () => {
    const adminA = await createUser(UserRole.ADMIN);
    const adminB = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const teamA = await createTeam(adminA.id);
    const teamB = await createTeam(adminB.id);
    await addTeamMember(teamA.id, member.id);

    const channel = await channels.createChannel(viewerFor(adminA, teamA.id), {
      name: 'Team A',
      visibility: ChatChannelVisibility.TEAM,
      teamId: teamA.publicId,
    });
    await channels.joinChannel(viewerFor(member, teamA.id), channel.id);
    await send(adminA, channel.id, 'Team A planning.');

    const memberViewer = viewerFor(member, teamA.id);
    const first = await summaries.summarizeConversation(
      memberViewer,
      channel.id,
      { range: CONNECT_SUMMARY_RANGE.LAST_50 },
    );

    expect(first.summary).not.toBeNull();
    expect(calls).toHaveLength(1);

    // The participant row still exists; only live Team membership is removed.
    await prisma.teamMember.update({
      where: { memberId: member.id },
      data: { teamId: teamB.id },
    });

    await expect(
      summaries.summarizeConversation(memberViewer, channel.id, {
        range: CONNECT_SUMMARY_RANGE.LAST_50,
      }),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
    });
    expect(calls).toHaveLength(1);
  });

  it('fails closed when membership changes during generation', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const outsiderAdmin = await createUser(UserRole.ADMIN);
    const team = await createTeam(admin.id);
    const outsideTeam = await createTeam(outsiderAdmin.id);
    await addTeamMember(team.id, member.id);

    const channel = await channels.createChannel(viewerFor(admin, team.id), {
      name: 'Live membership',
      visibility: ChatChannelVisibility.TEAM,
      teamId: team.publicId,
    });
    await channels.joinChannel(viewerFor(member, team.id), channel.id);
    await send(admin, channel.id, 'A message during generation.');

    responder = async () => {
      await prisma.teamMember.update({
        where: { memberId: member.id },
        data: { teamId: outsideTeam.id },
      });

      return { text: VALID_SUMMARY, model: 'gemini-test' };
    };

    await expect(
      summaries.summarizeConversation(viewerFor(member, team.id), channel.id, {
        range: CONNECT_SUMMARY_RANGE.LAST_50,
      }),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
    });
    expect(calls).toHaveLength(1);
  });

  it('excludes a hard-deleted message from the summary input', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'First retained message.');
    await send(admin, conversation.id, 'Deleted secret marker.');
    await send(admin, conversation.id, 'Third retained message.');

    await prisma.chatMessage.delete({
      where: {
        conversationId_sequence: {
          conversationId: conversation.internalId,
          sequence: 2n,
        },
      },
    });

    const result = await summaries.summarizeConversation(
      viewerFor(member, team.id),
      conversation.id,
      { range: CONNECT_SUMMARY_RANGE.LAST_50 },
    );

    expect(result.messages.count).toBe(2);
    expect(calls[0]?.userPrompt).toContain('First retained message.');
    expect(calls[0]?.userPrompt).toContain('Third retained message.');
    expect(calls[0]?.userPrompt).not.toContain('Deleted secret marker.');
  });

  it('uses the reader read position and excludes their own messages for UNREAD', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'Read message one.');
    await send(admin, conversation.id, 'Unread message two.');
    await send(admin, conversation.id, 'Unread message three.');
    await readPositions.markRead(viewerFor(member, team.id), conversation.id, {
      sequence: '1',
    });
    await send(member, conversation.id, 'My own reply is never unread.');

    const result = await summaries.summarizeConversation(
      viewerFor(member, team.id),
      conversation.id,
      { range: CONNECT_SUMMARY_RANGE.UNREAD },
    );

    expect(result.messages.count).toBe(2);
    expect(result.messages.firstSequence).toBe('2');
    expect(result.messages.lastSequence).toBe('3');
    expect(calls[0]?.userPrompt).toContain('Unread message two.');
    expect(calls[0]?.userPrompt).toContain('Unread message three.');
    expect(calls[0]?.userPrompt).not.toContain('Read message one.');
    expect(calls[0]?.userPrompt).not.toContain('My own reply');
  });

  it('treats custom date bounds as inclusive absolute instants', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'Inside the window first.');
    await send(admin, conversation.id, 'Inside the window second.');
    await send(admin, conversation.id, 'Outside the window.');

    await setCreatedAt(
      conversation.internalId,
      1n,
      new Date('2026-12-01T10:00:00.000Z'),
    );
    await setCreatedAt(
      conversation.internalId,
      2n,
      new Date('2026-12-01T12:00:00.000Z'),
    );
    await setCreatedAt(
      conversation.internalId,
      3n,
      new Date('2026-12-02T10:00:00.000Z'),
    );

    const result = await summaries.summarizeConversation(
      viewerFor(member, team.id),
      conversation.id,
      {
        range: CONNECT_SUMMARY_RANGE.CUSTOM,
        from: '2026-12-01T10:00:00.000Z',
        to: '2026-12-01T12:00:00.000Z',
      },
    );

    expect(result.messages.count).toBe(2);
    expect(result.window).toEqual({
      from: '2026-12-01T10:00:00.000Z',
      to: '2026-12-01T12:00:00.000Z',
    });
    expect(calls[0]?.userPrompt).toContain('Inside the window second.');
    expect(calls[0]?.userPrompt).not.toContain('Outside the window.');
  });

  it('applies the UTC TODAY boundary against real timestamps', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'YESTERDAY_MARKER');
    await send(admin, conversation.id, 'TODAY_MARKER');

    const now = new Date();
    const dayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    await setCreatedAt(
      conversation.internalId,
      1n,
      new Date(dayStart.getTime() - 1),
    );
    await setCreatedAt(conversation.internalId, 2n, dayStart);

    const result = await summaries.summarizeConversation(
      viewerFor(member, team.id),
      conversation.id,
      { range: CONNECT_SUMMARY_RANGE.TODAY },
    );

    expect(result.messages.count).toBe(1);
    expect(result.messages.firstSequence).toBe('2');
    expect(calls[0]?.userPrompt).toContain('TODAY_MARKER');
    expect(calls[0]?.userPrompt).not.toContain('YESTERDAY_MARKER');
  });

  it('truncates a long conversation transparently to the latest 50', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await prisma.chatMessage.createMany({
      data: Array.from({ length: 205 }, (_, index) => ({
        conversationId: conversation.internalId,
        authorId: admin.id,
        sequence: BigInt(index + 1),
        body: `message ${index + 1}`,
      })),
    });
    await prisma.chatConversation.update({
      where: { id: conversation.internalId },
      data: { sequenceCounter: 205n },
    });

    const result = await summaries.summarizeConversation(
      viewerFor(member, team.id),
      conversation.id,
      { range: CONNECT_SUMMARY_RANGE.LAST_50 },
    );

    expect(result.messages).toMatchObject({
      count: 50,
      truncated: true,
      firstSequence: '156',
      lastSequence: '205',
    });
    expect(result.limitations).toContain(CONNECT_SUMMARY_LAST_50_LIMITATION);
    expect(calls[0]?.userPrompt).toContain('message 205');
    expect(calls[0]?.userPrompt).toContain('message 156');
    expect(calls[0]?.userPrompt).not.toContain('message 155');
  });

  it('sends the provider only messages from the authorized conversation', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const memberA = await createUser(UserRole.MEMBER);
    const memberB = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, memberA.id);
    await addTeamMember(team.id, memberB.id);

    const conversationA = await createDirect(admin, memberA);
    const conversationB = await createDirect(admin, memberB);

    await send(admin, conversationA.id, 'AUTHORIZED_MARKER_A');
    await send(admin, conversationB.id, 'FOREIGN_SECRET_B');

    await summaries.summarizeConversation(
      viewerFor(memberA, team.id),
      conversationA.id,
      { range: CONNECT_SUMMARY_RANGE.LAST_50 },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.userPrompt).toContain('AUTHORIZED_MARKER_A');
    expect(calls[0]?.userPrompt).not.toContain('FOREIGN_SECRET_B');
  });

  it('leaves every messaging record unchanged when the provider fails', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'First message.');
    await send(admin, conversation.id, 'Second message.');

    const before = await snapshotCounts(conversation.internalId);

    responder = () =>
      Promise.reject(
        new AppException(
          HttpStatus.SERVICE_UNAVAILABLE,
          APP_ERROR_CODE.AI_PROVIDER_UNAVAILABLE,
          'The AI provider is unavailable.',
        ),
      );

    await expect(
      summaries.summarizeConversation(
        viewerFor(member, team.id),
        conversation.id,
        { range: CONNECT_SUMMARY_RANGE.LAST_50 },
      ),
    ).rejects.toMatchObject({
      response: { code: APP_ERROR_CODE.AI_PROVIDER_UNAVAILABLE },
    });

    expect(await snapshotCounts(conversation.internalId)).toEqual(before);
  });

  it('creates no summary, Task, Notification or Activity record', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'A message to summarize.');

    const before = await snapshotCounts(conversation.internalId);

    const result = await summaries.summarizeConversation(
      viewerFor(member, team.id),
      conversation.id,
      { range: CONNECT_SUMMARY_RANGE.LAST_50 },
    );

    expect(result.summary).not.toBeNull();
    expect(await snapshotCounts(conversation.internalId)).toEqual(before);
    expect(
      (prisma as unknown as Record<string, unknown>).chatSummary,
    ).toBeUndefined();
  });

  it('rejects a suspended account before reading messages', async () => {
    const admin = await createUser(UserRole.ADMIN);
    const member = await createUser(UserRole.MEMBER);
    const team = await createTeam(admin.id);
    await addTeamMember(team.id, member.id);
    const conversation = await createDirect(admin, member);

    await send(admin, conversation.id, 'Visible only while active.');
    await prisma.user.update({
      where: { id: member.id },
      data: { status: UserStatus.SUSPENDED },
    });

    await expect(
      summaries.summarizeConversation(
        viewerFor(member, team.id),
        conversation.id,
        { range: CONNECT_SUMMARY_RANGE.LAST_50 },
      ),
    ).rejects.toMatchObject({
      response: { code: APP_ERROR_CODE.ACCOUNT_SUSPENDED },
    });
    expect(calls).toHaveLength(0);
  });

  async function snapshotCounts(conversationId: string) {
    const [
      chatMessages,
      chatParticipants,
      readPositionRows,
      notifications,
      activities,
      tasks,
    ] = await Promise.all([
      prisma.chatMessage.count({ where: { conversationId } }),
      prisma.chatParticipant.count({ where: { conversationId } }),
      prisma.chatReadPosition.count({ where: { conversationId } }),
      prisma.notification.count({ where: { targetId: conversationId } }),
      prisma.activityLog.count(),
      prisma.task.count(),
    ]);

    return {
      chatMessages,
      chatParticipants,
      readPositionRows,
      notifications,
      activities,
      tasks,
    };
  }

  async function setCreatedAt(
    conversationId: string,
    sequence: bigint,
    createdAt: Date,
  ): Promise<void> {
    await prisma.chatMessage.update({
      where: {
        conversationId_sequence: { conversationId, sequence },
      },
      data: { createdAt },
    });
  }

  async function send(
    sender: TestUser,
    conversationPublicId: string,
    body: string,
  ) {
    return messages.sendMessage(viewerFor(sender), conversationPublicId, {
      body,
      clientMessageId: randomUUID(),
    });
  }

  async function createDirect(sender: TestUser, recipient: TestUser) {
    const result = await conversations.createDirectConversation(
      viewerFor(sender),
      { userId: recipient.publicId },
    );
    const row = await prisma.chatConversation.findUnique({
      where: { publicId: result.conversation.id },
      select: { id: true },
    });

    if (!row) {
      throw new Error('Direct conversation was not persisted.');
    }

    return {
      ...result.conversation,
      internalId: row.id,
      type: ChatConversationType.DIRECT,
    };
  }

  async function createUser(
    role: UserRole,
    status: UserStatus = UserStatus.ACTIVE,
  ): Promise<TestUser> {
    const suffix = randomUUID();
    const user = await prisma.user.create({
      data: {
        id: `connect-ai1-${suffix}`,
        publicId: randomUUID(),
        name: `${role} ${suffix.slice(0, 6)}`,
        email: `connect-ai1-${suffix}@operix.test`,
        role,
        status,
      },
      select: {
        id: true,
        publicId: true,
        name: true,
        role: true,
        status: true,
      },
    });
    userIds.push(user.id);
    return user;
  }

  async function createTeam(adminId: string): Promise<TestTeam> {
    const suffix = randomUUID();
    const team = await prisma.team.create({
      data: {
        publicId: randomUUID(),
        name: `Team ${suffix.slice(0, 6)}`,
        adminId,
      },
      select: { id: true, publicId: true, name: true },
    });
    teamIds.push(team.id);
    return team;
  }

  async function addTeamMember(teamId: string, userId: string): Promise<void> {
    await prisma.teamMember.create({ data: { teamId, memberId: userId } });
  }

  function viewerFor(
    user: TestUser,
    teamId: string | null = null,
  ): OperixViewer {
    return {
      userId: user.id,
      role: user.role,
      status: user.status,
      scope:
        user.role === UserRole.SUPER_ADMIN
          ? { type: 'GLOBAL' }
          : user.role === UserRole.ADMIN
            ? { type: 'ADMIN', teamIds: teamId ? [teamId] : [] }
            : { type: 'MEMBER', teamId },
    };
  }
});
