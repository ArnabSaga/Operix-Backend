import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import {
  ChatChannelVisibility,
  ChatConversationType,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { assertDisposableTestDatabase } from '../../../support/database/disposable-database-preflight';
import { ChatAccessService } from '../../../../src/modules/connect/chat-access.service';
import { ChatChannelService } from '../../../../src/modules/connect/chat-channel.service';
import { ChatConversationService } from '../../../../src/modules/connect/chat-conversation.service';
import { ChatMessageService } from '../../../../src/modules/connect/chat-message.service';
import { ChatReactionService } from '../../../../src/modules/connect/chat-reaction.service';
import { ChatReadPositionService } from '../../../../src/modules/connect/chat-read-position.service';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createEventPublisherStub } from '../../../support/connect/event-publisher.stub';
import { createSubscriptionStub } from '../../../support/connect/subscription.stub';

/**
 * CONNECT-B2 integration coverage.
 *
 * Runs only against an explicitly acknowledged disposable database; the shared
 * Neon database is never contacted. The suite exercises the real transaction
 * protocol (conversation row lock, unique indexes, monotonic read position) that
 * a mocked client cannot prove.
 */
describe('CONNECT-B2 connect foundation', () => {
  let prisma: PrismaService;
  let access: ChatAccessService;
  let conversations: ChatConversationService;
  let messages: ChatMessageService;
  let channels: ChatChannelService;
  let reactions: ChatReactionService;
  let readPositions: ChatReadPositionService;

  const userIds: string[] = [];
  const teamIds: string[] = [];

  beforeAll(() => {
    const databaseUrl = getTestDatabaseUrl();
    assertDisposableTestDatabase(process.env);

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    access = new ChatAccessService();
    const publisher = createEventPublisherStub();
    const subscriptions = createSubscriptionStub();

    conversations = new ChatConversationService(prisma, access, publisher);
    messages = new ChatMessageService(prisma, access, publisher);
    channels = new ChatChannelService(prisma, access, publisher, subscriptions);
    reactions = new ChatReactionService(prisma, access, publisher);
    readPositions = new ChatReadPositionService(prisma, access, publisher);
  });

  afterEach(async () => {
    if (userIds.length === 0) return;

    // Deleting every conversation a test user participates in also removes the
    // channel, messages, reactions, read positions and participants through the
    // documented cascades; it must happen before the User and Team deletes
    // because the Connect foreign keys are RESTRICT.
    await prisma.chatConversation.deleteMany({
      where: { participants: { some: { userId: { in: userIds } } } },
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

  describe('direct conversations', () => {
    it('returns one conversation for concurrent creation in either direction', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const member = await createUser(UserRole.MEMBER);

      const [first, second] = await Promise.all([
        conversations.createDirectConversation(
          viewerFor(superAdmin, { type: 'GLOBAL' }),
          { userId: member.publicId },
        ),
        conversations.createDirectConversation(
          viewerFor(member, { type: 'MEMBER', teamId: null }),
          { userId: superAdmin.publicId },
        ),
      ]);

      expect(first.conversation.id).toBe(second.conversation.id);

      const stored = await prisma.chatConversation.findUniqueOrThrow({
        where: { publicId: first.conversation.id },
        select: {
          id: true,
          type: true,
          _count: { select: { participants: true, readPositions: true } },
        },
      });

      expect(stored.type).toBe(ChatConversationType.DIRECT);
      expect(stored._count.participants).toBe(2);
      expect(stored._count.readPositions).toBe(2);
    });

    it('rejects a self conversation and an inactive recipient', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const inactive = await createUser(UserRole.MEMBER, UserStatus.SUSPENDED);

      await expect(
        conversations.createDirectConversation(
          viewerFor(superAdmin, { type: 'GLOBAL' }),
          { userId: superAdmin.publicId },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.SELF_CONVERSATION_NOT_ALLOWED },
      });

      await expect(
        conversations.createDirectConversation(
          viewerFor(superAdmin, { type: 'GLOBAL' }),
          { userId: inactive.publicId },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.RECIPIENT_NOT_ACTIVE },
      });
    });

    it('denies a cross-Team Member to Member direct message', async () => {
      const adminA = await createUser(UserRole.ADMIN);
      const adminB = await createUser(UserRole.ADMIN);
      const teamA = await createTeam(adminA.id);
      const teamB = await createTeam(adminB.id);
      const memberA = await createUser(UserRole.MEMBER);
      const memberB = await createUser(UserRole.MEMBER);
      await addTeamMember(teamA.id, memberA.id);
      await addTeamMember(teamB.id, memberB.id);

      await expect(
        conversations.createDirectConversation(
          viewerFor(memberA, { type: 'MEMBER', teamId: teamA.id }),
          { userId: memberB.publicId },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.RECIPIENT_NOT_ELIGIBLE },
      });
    });

    it('hides an unrelated direct conversation from a Super Admin', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const outsider = await createUser(UserRole.SUPER_ADMIN);

      const created = await conversations.createDirectConversation(
        viewerFor(sender, { type: 'GLOBAL' }),
        { userId: recipient.publicId },
      );

      await expect(
        messages.listMessages(
          viewerFor(outsider, { type: 'GLOBAL' }),
          created.conversation.id,
          {},
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });
    });
  });

  describe('messages', () => {
    it('assigns distinct consecutive sequences to concurrent sends', async () => {
      const senderA = await createUser(UserRole.SUPER_ADMIN);
      const senderB = await createUser(UserRole.MEMBER);
      const created = await conversations.createDirectConversation(
        viewerFor(senderA, { type: 'GLOBAL' }),
        { userId: senderB.publicId },
      );

      await Promise.all([
        messages.sendMessage(
          viewerFor(senderA, { type: 'GLOBAL' }),
          created.conversation.id,
          { body: 'from A', clientMessageId: `a-${randomUUID()}` },
        ),
        messages.sendMessage(
          viewerFor(senderB, { type: 'MEMBER', teamId: null }),
          created.conversation.id,
          { body: 'from B', clientMessageId: `b-${randomUUID()}` },
        ),
      ]);

      const page = await messages.listMessages(
        viewerFor(senderA, { type: 'GLOBAL' }),
        created.conversation.id,
        { limit: 50 },
      );

      expect(page.data.map((message) => message.sequence)).toEqual(['1', '2']);

      const conversation = await prisma.chatConversation.findUniqueOrThrow({
        where: { publicId: created.conversation.id },
        select: { sequenceCounter: true, lastMessageAt: true },
      });

      expect(conversation.sequenceCounter).toBe(2n);
      expect(conversation.lastMessageAt).not.toBeNull();
    });

    it('returns the original row for a retried clientMessageId', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const created = await conversations.createDirectConversation(
        viewerFor(sender, { type: 'GLOBAL' }),
        { userId: recipient.publicId },
      );
      const clientMessageId = `retry-${randomUUID()}`;

      const first = await messages.sendMessage(
        viewerFor(sender, { type: 'GLOBAL' }),
        created.conversation.id,
        { body: 'once', clientMessageId },
      );
      const second = await messages.sendMessage(
        viewerFor(sender, { type: 'GLOBAL' }),
        created.conversation.id,
        { body: 'once', clientMessageId },
      );

      expect(second.created).toBe(false);
      expect(second.message.id).toBe(first.message.id);

      const storedConversation =
        await prisma.chatConversation.findUniqueOrThrow({
          where: { publicId: created.conversation.id },
          select: { id: true },
        });
      await expect(
        prisma.chatMessage.count({
          where: { conversationId: storedConversation.id },
        }),
      ).resolves.toBe(1);

      await expect(
        messages.sendMessage(
          viewerFor(sender, { type: 'GLOBAL' }),
          created.conversation.id,
          { body: 'changed', clientMessageId },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.MESSAGE_ID_REUSED },
      });
    });

    it('rolls back the sequence allocation when the insert transaction fails', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const created = await conversations.createDirectConversation(
        viewerFor(sender, { type: 'GLOBAL' }),
        { userId: recipient.publicId },
      );

      await messages.sendMessage(
        viewerFor(sender, { type: 'GLOBAL' }),
        created.conversation.id,
        { body: 'committed', clientMessageId: `ok-${randomUUID()}` },
      );

      const conversationId = await prisma.chatConversation
        .findUniqueOrThrow({
          where: { publicId: created.conversation.id },
          select: { id: true },
        })
        .then((row) => row.id);

      await expect(
        prisma.$transaction(async (tx) => {
          await tx.$queryRaw`
            UPDATE "chat_conversation"
            SET "sequenceCounter" = "sequenceCounter" + 1
            WHERE "id" = ${conversationId}
          `;
          await tx.chatMessage.create({
            data: {
              conversationId,
              authorId: sender.id,
              sequence: 2n,
              body: 'rolled back',
              clientMessageId: `rollback-${randomUUID()}`,
            },
          });
          throw new Error('forced rollback');
        }),
      ).rejects.toThrow('forced rollback');

      const after = await prisma.chatConversation.findUniqueOrThrow({
        where: { id: conversationId },
        select: {
          sequenceCounter: true,
          _count: { select: { messages: true } },
        },
      });

      expect(after.sequenceCounter).toBe(1n);
      expect(after._count.messages).toBe(1);
    });
  });

  describe('read positions and unread counts', () => {
    it('counts only the other participant messages and never moves backwards', async () => {
      const memberA = await createUser(UserRole.SUPER_ADMIN);
      const memberB = await createUser(UserRole.MEMBER);
      const created = await conversations.createDirectConversation(
        viewerFor(memberA, { type: 'GLOBAL' }),
        { userId: memberB.publicId },
      );

      await messages.sendMessage(
        viewerFor(memberA, { type: 'GLOBAL' }),
        created.conversation.id,
        { body: 'a1', clientMessageId: `a1-${randomUUID()}` },
      );
      await messages.sendMessage(
        viewerFor(memberA, { type: 'GLOBAL' }),
        created.conversation.id,
        { body: 'a2', clientMessageId: `a2-${randomUUID()}` },
      );
      await messages.sendMessage(
        viewerFor(memberB, { type: 'MEMBER', teamId: null }),
        created.conversation.id,
        { body: 'b1', clientMessageId: `b1-${randomUUID()}` },
      );

      const unread = await conversations.getConversation(
        viewerFor(memberB, { type: 'MEMBER', teamId: null }),
        created.conversation.id,
      );

      // Two messages from A, never B's own message.
      expect(unread.unreadCount).toBe(2);
      expect(unread.lastReadSequence).toBe('0');

      const first = await readPositions.markRead(
        viewerFor(memberB, { type: 'MEMBER', teamId: null }),
        created.conversation.id,
        { sequence: '3' },
      );
      expect(first.lastReadSequence).toBe('3');
      expect(first.unreadCount).toBe(0);

      const backwards = await readPositions.markRead(
        viewerFor(memberB, { type: 'MEMBER', teamId: null }),
        created.conversation.id,
        { sequence: '1' },
      );
      expect(backwards.lastReadSequence).toBe('3');

      await expect(
        readPositions.markRead(
          viewerFor(memberB, { type: 'MEMBER', teamId: null }),
          created.conversation.id,
          { sequence: '99' },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.READ_SEQUENCE_INVALID },
      });
    });
    it('keeps the highest position under concurrent read updates', async () => {
      const memberA = await createUser(UserRole.SUPER_ADMIN);
      const memberB = await createUser(UserRole.MEMBER);
      const created = await conversations.createDirectConversation(
        viewerFor(memberA, { type: 'GLOBAL' }),
        { userId: memberB.publicId },
      );

      for (const body of ['m1', 'm2', 'm3']) {
        await messages.sendMessage(
          viewerFor(memberA, { type: 'GLOBAL' }),
          created.conversation.id,
          { body, clientMessageId: `${body}-${randomUUID()}` },
        );
      }

      const viewerB = viewerFor(memberB, { type: 'MEMBER', teamId: null });

      const results = await Promise.all([
        readPositions.markRead(viewerB, created.conversation.id, {
          sequence: '1',
        }),
        readPositions.markRead(viewerB, created.conversation.id, {
          sequence: '3',
        }),
        readPositions.markRead(viewerB, created.conversation.id, {
          sequence: '2',
        }),
      ]);

      expect(
        results.reduce(
          (highest, result) =>
            Math.max(highest, Number(result.lastReadSequence)),
          0,
        ),
      ).toBe(3);

      const detail = await conversations.getConversation(
        viewerB,
        created.conversation.id,
      );
      expect(detail.lastReadSequence).toBe('3');
      expect(detail.unreadCount).toBe(0);
    });
  });

  describe('reactions', () => {
    it('is idempotent under concurrent identical adds and repeated removals', async () => {
      const memberA = await createUser(UserRole.SUPER_ADMIN);
      const memberB = await createUser(UserRole.MEMBER);
      const created = await conversations.createDirectConversation(
        viewerFor(memberA, { type: 'GLOBAL' }),
        { userId: memberB.publicId },
      );
      const sent = await messages.sendMessage(
        viewerFor(memberA, { type: 'GLOBAL' }),
        created.conversation.id,
        { body: 'react to me', clientMessageId: `react-${randomUUID()}` },
      );

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          reactions.addReaction(
            viewerFor(memberB, { type: 'MEMBER', teamId: null }),
            created.conversation.id,
            sent.message.id,
            '👍',
          ),
        ),
      );

      expect(results[0]?.reactions).toEqual([
        { emoji: '👍', count: 1, reactedByViewer: true },
      ]);

      const second = await reactions.addReaction(
        viewerFor(memberA, { type: 'GLOBAL' }),
        created.conversation.id,
        sent.message.id,
        '👍',
      );
      expect(second.reactions).toEqual([
        { emoji: '👍', count: 2, reactedByViewer: true },
      ]);

      await reactions.removeReaction(
        viewerFor(memberB, { type: 'MEMBER', teamId: null }),
        created.conversation.id,
        sent.message.id,
        '👍',
      );
      const removedTwice = await reactions.removeReaction(
        viewerFor(memberB, { type: 'MEMBER', teamId: null }),
        created.conversation.id,
        sent.message.id,
        '👍',
      );

      expect(removedTwice.reactions).toEqual([
        { emoji: '👍', count: 1, reactedByViewer: false },
      ]);
    });
  });

  describe('channels', () => {
    it('creates a Team channel atomically with an owner participant', async () => {
      const admin = await createUser(UserRole.ADMIN);
      const team = await createTeam(admin.id);

      const channel = await channels.createChannel(
        viewerFor(admin, { type: 'ADMIN', teamIds: [team.id] }),
        {
          name: 'Pharmacy Ops',
          description: 'Daily operations',
          visibility: ChatChannelVisibility.TEAM,
          teamId: team.publicId,
        },
      );

      expect(channel.visibility).toBe(ChatChannelVisibility.TEAM);
      expect(channel.viewerRole).toBe(ChatParticipantRole.ADMIN);
      expect(channel.team?.id).toBe(team.publicId);
      expect(channel.participants).toHaveLength(1);
      expect(channel.lastReadSequence).toBe('0');

      const stored = await prisma.chatConversation.findUniqueOrThrow({
        where: { publicId: channel.id },
        select: {
          type: true,
          _count: { select: { participants: true } },
          channel: { select: { ownerId: true, teamId: true } },
        },
      });

      expect(stored.type).toBe(ChatConversationType.CHANNEL);
      expect(stored._count.participants).toBe(1);
      expect(stored.channel?.ownerId).toBe(admin.id);
      expect(stored.channel?.teamId).toBe(team.id);
    });

    it('revokes Team channel access immediately after a Team transfer', async () => {
      const admin = await createUser(UserRole.ADMIN);
      const teamA = await createTeam(admin.id);
      const teamB = await createTeam(admin.id);
      const member = await createUser(UserRole.MEMBER);
      await addTeamMember(teamA.id, member.id);

      const channel = await channels.createChannel(
        viewerFor(admin, { type: 'ADMIN', teamIds: [teamA.id, teamB.id] }),
        {
          name: 'Team A channel',
          visibility: ChatChannelVisibility.TEAM,
          teamId: teamA.publicId,
        },
      );

      await channels.joinChannel(
        viewerFor(member, { type: 'MEMBER', teamId: teamA.id }),
        channel.id,
      );

      const message = await messages.sendMessage(
        viewerFor(member, { type: 'MEMBER', teamId: teamA.id }),
        channel.id,
        { body: 'before transfer', clientMessageId: `t-${randomUUID()}` },
      );
      expect(message.message.sequence).toBe('1');

      await prisma.teamMember.update({
        where: { memberId: member.id },
        data: { teamId: teamB.id },
      });

      const transferred = viewerFor(member, {
        type: 'MEMBER',
        teamId: teamB.id,
      });

      await expect(
        messages.listMessages(transferred, channel.id, {}),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });

      await expect(
        messages.sendMessage(transferred, channel.id, {
          body: 'after transfer',
          clientMessageId: `t2-${randomUUID()}`,
        }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });

      const list = await conversations.listConversations(transferred, {
        page: 1,
        limit: 20,
      });
      expect(
        list.data.find((conversation) => conversation.id === channel.id),
      ).toBeUndefined();
    });

    it('transfers ownership and blocks the owner from leaving first', async () => {
      const owner = await createUser(UserRole.SUPER_ADMIN);
      const successor = await createUser(UserRole.MEMBER);

      const channel = await channels.createChannel(
        viewerFor(owner, { type: 'GLOBAL' }),
        {
          name: 'Private room',
          visibility: ChatChannelVisibility.PRIVATE,
        },
      );

      await channels.addParticipant(
        viewerFor(owner, { type: 'GLOBAL' }),
        channel.id,
        { userId: successor.publicId },
      );

      await expect(
        channels.leaveChannel(viewerFor(owner, { type: 'GLOBAL' }), channel.id),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CHANNEL_OWNER_MUST_TRANSFER },
      });

      const transferred = await channels.transferOwnership(
        viewerFor(owner, { type: 'GLOBAL' }),
        channel.id,
        { userId: successor.publicId },
      );

      expect(transferred.owner.id).toBe(successor.publicId);
      expect(
        transferred.participants.find(
          (participant) => participant.user.id === successor.publicId,
        )?.role,
      ).toBe(ChatParticipantRole.ADMIN);
      expect(
        transferred.participants.find(
          (participant) => participant.user.id === owner.publicId,
        )?.role,
      ).toBe(ChatParticipantRole.MEMBER);

      await expect(
        channels.leaveChannel(viewerFor(owner, { type: 'GLOBAL' }), channel.id),
      ).resolves.toEqual({ left: true });

      const denied = await channels
        .listChannels(viewerFor(owner, { type: 'GLOBAL' }), {
          page: 1,
          limit: 20,
          visibility: ChatChannelVisibility.PRIVATE,
        })
        .then((result) => result.data.find((item) => item.id === channel.id));
      expect(denied).toBeUndefined();
    });

    it('does not expose a Private channel to a non-participant Super Admin', async () => {
      const owner = await createUser(UserRole.MEMBER);
      const outsider = await createUser(UserRole.SUPER_ADMIN);

      const channel = await channels.createChannel(
        viewerFor(owner, { type: 'MEMBER', teamId: null }),
        {
          name: 'Secret',
          visibility: ChatChannelVisibility.PRIVATE,
        },
      );

      await expect(
        channels.getChannel(
          viewerFor(outsider, { type: 'GLOBAL' }),
          channel.id,
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });
    });
  });

  async function createUser(
    role: UserRole,
    status: UserStatus = UserStatus.ACTIVE,
  ) {
    const suffix = randomUUID();
    const user = await prisma.user.create({
      data: {
        id: `connect-it-${suffix}`,
        publicId: randomUUID(),
        name: `${role} ${suffix.slice(0, 6)}`,
        email: `connect-${suffix}@operix.test`,
        role,
        status,
      },
      select: { id: true, publicId: true, role: true, status: true },
    });
    userIds.push(user.id);
    return user;
  }

  async function createTeam(adminId: string) {
    const team = await prisma.team.create({
      data: {
        publicId: randomUUID(),
        name: `Connect Team ${randomUUID().slice(0, 8)}`,
        adminId,
      },
      select: { id: true, publicId: true },
    });
    teamIds.push(team.id);
    return team;
  }

  async function addTeamMember(teamId: string, memberId: string) {
    await prisma.teamMember.create({ data: { teamId, memberId } });
  }

  function viewerFor(
    user: { id: string; role: UserRole; status: UserStatus },
    scope: OperixViewer['scope'],
  ): OperixViewer {
    return {
      userId: user.id,
      role: user.role,
      status: user.status,
      scope,
    };
  }
});
