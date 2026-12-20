import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../../generated/prisma/client';
import {
  ChatChannelVisibility,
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
import { ChatSearchService } from '../../../../src/modules/connect/chat-search.service';
import { PrismaService } from '../../../../src/database/prisma.service';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import { ConnectEventPublisher } from '../../../../src/modules/connect/realtime/connect-event.publisher';
import type { ConnectSocketRegistry } from '../../../../src/modules/connect/realtime/connect-socket.registry';
import { createEventPublisherStub } from '../../../support/connect/event-publisher.stub';
import { createSubscriptionStub } from '../../../support/connect/subscription.stub';

/**
 * CONNECT-B4 integration coverage.
 *
 * Every isolation claim is made against a real PostgreSQL database, because the
 * authorization predicate, the `simple` text-search configuration and the GIN
 * index behaviour cannot be proven by a mock. The suite runs only against an
 * explicitly acknowledged disposable database; shared Neon and
 * `.env.test.local` are never contacted.
 */
describe('CONNECT-B4 authorized message search', () => {
  let prisma: PrismaService;
  let conversations: ChatConversationService;
  let channels: ChatChannelService;
  let messages: ChatMessageService;
  let reactions: ChatReactionService;
  let search: ChatSearchService;

  const userIds: string[] = [];
  const teamIds: string[] = [];
  const emitted: { event: string; payload: unknown }[] = [];

  beforeAll(() => {
    const databaseUrl = getTestDatabaseUrl();
    assertDisposableTestDatabase(process.env);

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    const access = new ChatAccessService();
    const publisher = createEventPublisherStub();
    const subscriptions = createSubscriptionStub();
    const registry = {
      isAttached: () => true,
      resolvePublicId: (userId: string) =>
        prisma.user
          .findUnique({ where: { id: userId }, select: { publicId: true } })
          .then((row) => row?.publicId ?? null),
      emitToConversation: (_room: string, event: string, payload: unknown) => {
        emitted.push({ event, payload });
      },
      emitToUser: () => undefined,
    } as unknown as ConnectSocketRegistry;

    conversations = new ChatConversationService(prisma, access, publisher);
    messages = new ChatMessageService(prisma, access, publisher);
    channels = new ChatChannelService(prisma, access, publisher, subscriptions);
    reactions = new ChatReactionService(
      prisma,
      access,
      new ConnectEventPublisher(registry),
    );
    search = new ChatSearchService(prisma, access);
  });

  afterEach(async () => {
    emitted.length = 0;

    if (userIds.length === 0) return;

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

  describe('scope isolation', () => {
    it('lets a same-Team Member find a Team-channel message and hides it from other Teams', async () => {
      const adminA = await createUser(UserRole.ADMIN);
      const teamA = await createTeam(adminA.id);
      const memberA = await createUser(UserRole.MEMBER);
      const memberA2 = await createUser(UserRole.MEMBER);
      await addTeamMember(teamA.id, memberA.id);
      await addTeamMember(teamA.id, memberA2.id);

      const adminB = await createUser(UserRole.ADMIN);
      const teamB = await createTeam(adminB.id);
      const memberB = await createUser(UserRole.MEMBER);
      await addTeamMember(teamB.id, memberB.id);

      const adminAViewer: OperixViewer = {
        ...viewerFor(adminA),
        scope: { type: 'ADMIN', teamIds: [teamA.id] },
      };

      const channel = await channels.createChannel(adminAViewer, {
        name: 'Team A pharmacy',
        visibility: ChatChannelVisibility.TEAM,
        teamId: teamA.publicId,
      });

      await channels.joinChannel(memberViewer(memberA, teamA.id), channel.id);
      await channels.joinChannel(memberViewer(memberA2, teamA.id), channel.id);

      const token = uniqueToken();
      await send(
        memberViewer(memberA, teamA.id),
        channel.id,
        `quarterly ${token} review`,
      );

      const sameTeam = await search.searchMessages(
        memberViewer(memberA2, teamA.id),
        { q: token },
      );

      expect(sameTeam.meta.total).toBe(1);
      expect(first(sameTeam.data).conversation).toEqual({
        id: channel.id,
        type: 'CHANNEL',
        title: 'Team A pharmacy',
        channel: {
          name: 'Team A pharmacy',
          visibility: 'TEAM',
          team: { id: teamA.publicId, name: teamA.name },
        },
        counterpart: null,
      });

      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const outsiders: OperixViewer[] = [
        memberViewer(memberB, teamB.id),
        { ...viewerFor(adminB), scope: { type: 'ADMIN', teamIds: [teamB.id] } },
        viewerFor(superAdmin),
      ];

      for (const outsider of outsiders) {
        const denied = await search.searchMessages(outsider, { q: token });
        expect(denied.data).toEqual([]);
        expect(denied.meta.total).toBe(0);
      }
    });

    it('lets an Admin search a Team channel only after joining, even while administering the Team', async () => {
      const adminA = await createUser(UserRole.ADMIN);
      const teamA = await createTeam(adminA.id);
      const creator = await createUser(UserRole.MEMBER);
      await addTeamMember(teamA.id, creator.id);

      const adminAViewer: OperixViewer = {
        ...viewerFor(adminA),
        scope: { type: 'ADMIN', teamIds: [teamA.id] },
      };
      const creatorViewer = memberViewer(creator, teamA.id);

      const teamChannel = await channels.createChannel(adminAViewer, {
        name: 'Administered team channel',
        visibility: ChatChannelVisibility.TEAM,
        teamId: teamA.publicId,
      });
      await channels.joinChannel(creatorViewer, teamChannel.id);

      // Hand the channel over and leave, so the Team Admin is still the Team
      // administrator but holds no participant row.
      await channels.transferOwnership(adminAViewer, teamChannel.id, {
        userId: creator.publicId,
      });
      await channels.leaveChannel(adminAViewer, teamChannel.id);

      const token = uniqueToken();
      await send(creatorViewer, teamChannel.id, `admin scope ${token}`);

      // Administering the Team is not a participant row and therefore not read
      // access; the CONNECT-B2 gate requires membership.
      const beforeJoin = await search.searchMessages(adminAViewer, {
        q: token,
      });
      expect(beforeJoin.data).toEqual([]);

      await channels.joinChannel(adminAViewer, teamChannel.id);

      const afterJoin = await search.searchMessages(adminAViewer, { q: token });
      expect(afterJoin.meta.total).toBe(1);
    });

    it('never exposes a private channel to an uninvited Super Admin', async () => {
      const owner = await createUser(UserRole.MEMBER);
      const invitee = await createUser(UserRole.MEMBER);
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);

      const ownerViewer: OperixViewer = {
        ...viewerFor(owner),
        scope: { type: 'MEMBER', teamId: null },
      };

      const channel = await channels.createChannel(ownerViewer, {
        name: 'Secret room',
        visibility: ChatChannelVisibility.PRIVATE,
      });
      await channels.addParticipant(ownerViewer, channel.id, {
        userId: invitee.publicId,
      });

      const token = uniqueToken();
      await send(ownerViewer, channel.id, `hidden ${token}`);

      const outsider = viewerFor(superAdmin);

      await expect(
        search.searchMessages(outsider, { q: token }),
      ).resolves.toMatchObject({ data: [], meta: { total: 0 } });

      await expect(
        search.searchMessages(outsider, { conversationId: channel.id }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });

      const inviteeViewer: OperixViewer = {
        ...viewerFor(invitee),
        scope: { type: 'MEMBER', teamId: null },
      };
      const invited = await search.searchMessages(inviteeViewer, { q: token });
      expect(invited.meta.total).toBe(1);
    });

    it('revokes search results immediately after a Team transfer', async () => {
      const adminA = await createUser(UserRole.ADMIN);
      const teamA = await createTeam(adminA.id);
      const memberA = await createUser(UserRole.MEMBER);
      await addTeamMember(teamA.id, memberA.id);

      const adminAViewer: OperixViewer = {
        ...viewerFor(adminA),
        scope: { type: 'ADMIN', teamIds: [teamA.id] },
      };
      const channel = await channels.createChannel(adminAViewer, {
        name: 'Transferable',
        visibility: ChatChannelVisibility.TEAM,
        teamId: teamA.publicId,
      });
      await channels.joinChannel(memberViewer(memberA, teamA.id), channel.id);

      const token = uniqueToken();
      await send(
        memberViewer(memberA, teamA.id),
        channel.id,
        `before transfer ${token}`,
      );

      expect(
        (
          await search.searchMessages(memberViewer(memberA, teamA.id), {
            q: token,
          })
        ).meta.total,
      ).toBe(1);

      // A Team transfer removes the Team membership; the historical participant
      // row is deliberately preserved and must not grant access.
      const adminB = await createUser(UserRole.ADMIN);
      const teamB = await createTeam(adminB.id);
      await prisma.teamMember.delete({ where: { memberId: memberA.id } });
      await addTeamMember(teamB.id, memberA.id);

      const after = await search.searchMessages(
        memberViewer(memberA, teamB.id),
        {
          q: token,
        },
      );
      expect(after.data).toEqual([]);
      expect(after.meta.total).toBe(0);

      await expect(
        search.searchMessages(memberViewer(memberA, teamB.id), {
          conversationId: channel.id,
        }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });
    });

    it('requires organization-channel membership even though the channel is discoverable', async () => {
      const adminA = await createUser(UserRole.ADMIN);
      const memberA = await createUser(UserRole.MEMBER);

      const adminAViewer: OperixViewer = {
        ...viewerFor(adminA),
        scope: { type: 'ADMIN', teamIds: [] },
      };
      const channel = await channels.createChannel(adminAViewer, {
        name: 'Company wide',
        visibility: ChatChannelVisibility.ORGANIZATION,
      });

      const token = uniqueToken();
      await send(adminAViewer, channel.id, `announcement ${token}`);

      const member = viewerFor(memberA);
      expect((await search.searchMessages(member, { q: token })).data).toEqual(
        [],
      );

      await channels.joinChannel(member, channel.id);

      expect(
        (await search.searchMessages(member, { q: token })).meta.total,
      ).toBe(1);
    });

    it('does not leak a private snippet or a count through a shared query term', async () => {
      const ownerA = await createUser(UserRole.MEMBER);
      const ownerB = await createUser(UserRole.MEMBER);

      const ownerAViewer: OperixViewer = {
        ...viewerFor(ownerA),
        scope: { type: 'MEMBER', teamId: null },
      };
      const ownerBViewer: OperixViewer = {
        ...viewerFor(ownerB),
        scope: { type: 'MEMBER', teamId: null },
      };

      const shared = uniqueToken();
      const channelA = await channels.createChannel(ownerAViewer, {
        name: 'A',
        visibility: ChatChannelVisibility.PRIVATE,
      });
      const channelB = await channels.createChannel(ownerBViewer, {
        name: 'B',
        visibility: ChatChannelVisibility.PRIVATE,
      });

      await send(ownerAViewer, channelA.id, `public phrase ${shared}`);
      await send(
        ownerBViewer,
        channelB.id,
        `private phrase ${shared} salary leak`,
      );

      const result = await search.searchMessages(ownerAViewer, { q: shared });

      expect(result.meta.total).toBe(1);
      expect(result.data).toHaveLength(1);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('salary leak');
      expect(serialized).not.toContain(channelB.id);
    });
  });

  describe('filters and ranking', () => {
    it('filters by conversation, sender and date range, and supports both orderings', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const superAdminViewer = viewerFor(superAdmin);

      const conversation = await conversations.createDirectConversation(
        superAdminViewer,
        { userId: author.publicId },
      );
      const conversationId = conversation.conversation.id;

      const token = uniqueToken();
      const authorViewer = viewerFor(author);
      const firstMessage = await send(
        authorViewer,
        conversationId,
        `one ${token}`,
        { createdAt: new Date('2026-03-01T10:00:00.000Z') },
      );
      const secondMessage = await send(
        superAdminViewer,
        conversationId,
        `two ${token}`,
        { createdAt: new Date('2026-03-02T10:00:00.000Z') },
      );

      const byConversation = await search.searchMessages(superAdminViewer, {
        q: token,
        conversationId,
      });
      expect(sorted(byConversation.data)).toEqual(
        [firstMessage, secondMessage].sort(),
      );

      const bySender = await search.searchMessages(superAdminViewer, {
        q: token,
        senderId: author.publicId,
      });
      expect(bySender.data.map((row) => row.messageId)).toEqual([firstMessage]);

      const inRange = await search.searchMessages(superAdminViewer, {
        q: token,
        from: '2026-03-02T00:00:00.000Z',
        to: '2026-03-03T00:00:00.000Z',
      });
      expect(inRange.data.map((row) => row.messageId)).toEqual([secondMessage]);

      const oldestFirst = await search.searchMessages(superAdminViewer, {
        q: token,
        sort: 'oldest',
      });
      expect(oldestFirst.data.map((row) => row.messageId)).toEqual([
        firstMessage,
        secondMessage,
      ]);
      expect(oldestFirst.meta.sort).toBe('oldest');

      const newestFirst = await search.searchMessages(superAdminViewer, {
        q: token,
        sort: 'newest',
      });
      expect(newestFirst.data.map((row) => row.messageId)).toEqual([
        secondMessage,
        firstMessage,
      ]);
    });

    it('ranks multi-term and phrase queries and returns an empty state for no match', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );

      const token = uniqueToken();
      await send(viewer, conversation.conversation.id, `${token} alpha beta`);
      await send(viewer, conversation.conversation.id, `${token} gamma`);

      const multi = await search.searchMessages(viewer, {
        q: `${token} alpha`,
      });
      expect(multi.meta.total).toBe(1);
      expect(first(multi.data).relevance).toBeGreaterThan(0);

      const phrase = await search.searchMessages(viewer, {
        q: `"${token} alpha"`,
      });
      expect(phrase.meta.total).toBe(1);

      const noMatch = await search.searchMessages(viewer, {
        q: `${token} nonexistentterm`,
      });
      expect(noMatch.data).toEqual([]);
      expect(noMatch.meta.total).toBe(0);
      expect(noMatch.meta.query).toBe(`${token} nonexistentterm`);
    });

    it('searches Bengali text with the same simple configuration', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );

      const token = uniqueToken();
      await send(
        viewer,
        conversation.conversation.id,
        `মাসিক রিপোর্ট ${token}`,
      );

      // Verified against PostgreSQL 18: `simple` tokenizes Bengali words and
      // matches them, but applies no stemming, so only whole word forms match.
      const single = await search.searchMessages(viewer, { q: 'রিপোর্ট' });
      expect(single.meta.total).toBe(1);
      expect(first(single.data).excerpt).toContain('রিপোর্ট');

      const multi = await search.searchMessages(viewer, { q: 'মাসিক রিপোর্ট' });
      expect(multi.meta.total).toBe(1);
    });

    it('returns a stable newest-first browse for an empty query', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );

      for (let index = 0; index < 3; index += 1) {
        await send(viewer, conversation.conversation.id, `message ${index}`);
      }

      const result = await search.searchMessages(viewer, {});

      expect(result.meta.query).toBeNull();
      expect(result.meta.sort).toBe('newest');
      expect(result.meta.total).toBe(3);
      expect(result.data.every((row) => row.relevance === null)).toBe(true);
      expect(result.data.map((row) => row.excerpt)).toEqual([
        'message 2',
        'message 1',
        'message 0',
      ]);
    });

    it('pages a large result set without duplicates or gaps', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );

      const token = uniqueToken();
      for (let index = 0; index < 25; index += 1) {
        await send(
          viewer,
          conversation.conversation.id,
          `bulk ${token} ${index}`,
        );
      }

      const seen: string[] = [];

      for (let page = 1; page <= 3; page += 1) {
        const result = await search.searchMessages(viewer, {
          q: token,
          sort: 'oldest',
          page,
          limit: 10,
        });

        expect(result.meta.total).toBe(25);
        expect(result.meta.totalPages).toBe(3);
        expect(result.data).toHaveLength(page === 3 ? 5 : 10);
        seen.push(...result.data.map((row) => row.messageId));
      }

      expect(new Set(seen).size).toBe(25);
    });

    it('truncates a long message to a safe, term-centred excerpt', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );

      const token = uniqueToken();
      const longBody = `${'padding '.repeat(60)}${token}${' trailer'.repeat(60)}`;
      await send(viewer, conversation.conversation.id, longBody);

      const result = await search.searchMessages(viewer, { q: token });
      const excerpt = first(result.data).excerpt;

      expect(excerpt).toContain(token);
      expect(excerpt.length).toBeLessThanOrEqual(242);
      expect(excerpt).not.toContain('<mark');
    });
  });

  describe('index behaviour', () => {
    it('exposes the GIN full-text index for the search expression', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );

      for (let index = 0; index < 40; index += 1) {
        await send(
          viewer,
          conversation.conversation.id,
          `indexable row ${index}`,
        );
      }

      const token = uniqueToken();

      // `enable_seqscan = off` does not fabricate a result: it answers the real
      // question "can the planner use this index for this expression?". With 40
      // rows PostgreSQL would otherwise pick a sequential scan, which is the
      // correct choice for a tiny table.
      const plan = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');

        const rows = await tx.$queryRaw<{ 'QUERY PLAN': unknown }[]>(Prisma.sql`
          EXPLAIN (FORMAT JSON)
          SELECT m."id"
          FROM "chat_message" m
          WHERE to_tsvector('simple', m."body") @@ websearch_to_tsquery('simple', ${token})
        `);

        return JSON.stringify(rows);
      });

      expect(plan).toContain('chat_message_body_fts_idx');
    });
  });

  describe('reaction contract', () => {
    it('keeps concurrent identical reactions idempotent and broadcasts once', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );
      const conversationId = conversation.conversation.id;
      const message = await send(viewer, conversationId, 'react here');

      const results = await Promise.all([
        reactions.addReaction(viewer, conversationId, message, '👍'),
        reactions.addReaction(viewer, conversationId, message, '👍'),
        reactions.addReaction(viewer, conversationId, message, '👍'),
      ]);

      const stored = await prisma.chatReaction.count({
        where: { userId: superAdmin.id, emoji: '👍' },
      });

      expect(stored).toBe(1);
      expect(
        results.every((result) => first(result.reactions).count === 1),
      ).toBe(true);
      expect(
        emitted.filter((entry) => entry.event === 'reaction:changed'),
      ).toHaveLength(1);
    });

    it('broadcasts a viewer-neutral payload and keeps the actor response viewer-aware', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const author = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);
      const conversation = await conversations.createDirectConversation(
        viewer,
        {
          userId: author.publicId,
        },
      );
      const conversationId = conversation.conversation.id;
      const message = await send(viewer, conversationId, 'neutral payload');

      const response = await reactions.addReaction(
        viewer,
        conversationId,
        message,
        '🎉',
      );

      expect(response.reactions).toEqual([
        { emoji: '🎉', count: 1, reactedByViewer: true },
      ]);

      const broadcast = emitted.find(
        (entry) => entry.event === 'reaction:changed',
      );
      expect(broadcast).toBeDefined();
      const payload = broadcast?.payload as {
        messageId: string;
        actorId: string;
        emoji: string;
        action: string;
        reactions: { emoji: string; count: number }[];
      };

      expect(payload).toEqual({
        conversationId,
        messageId: message,
        actorId: superAdmin.publicId,
        emoji: '🎉',
        action: 'ADDED',
        reactions: [{ emoji: '🎉', count: 1 }],
      });
      expect(JSON.stringify(payload)).not.toContain('reactedByViewer');

      const removed = await reactions.removeReaction(
        viewer,
        conversationId,
        message,
        '🎉',
      );
      expect(removed.reactions).toEqual([]);

      const changes = emitted.filter(
        (entry) => entry.event === 'reaction:changed',
      );
      expect(changes).toHaveLength(2);
      expect(changes[1]?.payload).toMatchObject({ action: 'REMOVED' });
    });

    it('rejects a reaction to a message in another conversation', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const authorA = await createUser(UserRole.MEMBER);
      const authorB = await createUser(UserRole.MEMBER);
      const viewer = viewerFor(superAdmin);

      const conversationA = await conversations.createDirectConversation(
        viewer,
        {
          userId: authorA.publicId,
        },
      );
      const conversationB = await conversations.createDirectConversation(
        viewer,
        {
          userId: authorB.publicId,
        },
      );

      const messageInB = await send(
        viewer,
        conversationB.conversation.id,
        'in B',
      );

      await expect(
        reactions.addReaction(
          viewer,
          conversationA.conversation.id,
          messageInB,
          '👍',
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.MESSAGE_NOT_FOUND },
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
        id: `connect-b4-${suffix}`,
        publicId: randomUUID(),
        name: `${role} ${suffix.slice(0, 6)}`,
        email: `connect-b4-${suffix}@operix.test`,
        role,
        status,
      },
      select: { id: true, publicId: true, role: true, status: true },
    });
    userIds.push(user.id);
    return user;
  }

  async function createTeam(adminId: string) {
    const teamName = `B4 Team ${randomUUID().slice(0, 8)}`;
    const team = await prisma.team.create({
      data: {
        publicId: randomUUID(),
        name: teamName,
        adminId,
      },
      select: { id: true, publicId: true, name: true },
    });
    teamIds.push(team.id);
    return team;
  }

  async function addTeamMember(teamId: string, memberId: string) {
    await prisma.teamMember.create({ data: { teamId, memberId } });
  }

  async function send(
    viewer: OperixViewer,
    conversationPublicId: string,
    body: string,
    options: { createdAt?: Date } = {},
  ): Promise<string> {
    const result = await messages.sendMessage(viewer, conversationPublicId, {
      body,
      clientMessageId: randomUUID(),
    });

    if (options.createdAt) {
      await prisma.chatMessage.update({
        where: { publicId: result.message.id },
        data: { createdAt: options.createdAt },
      });
      await prisma.chatConversation.update({
        where: { publicId: conversationPublicId },
        data: { lastMessageAt: options.createdAt },
      });
    }

    return result.message.id;
  }

  function viewerFor(user: {
    id: string;
    role: UserRole;
    status: UserStatus;
  }): OperixViewer {
    return {
      userId: user.id,
      role: user.role,
      status: user.status,
      scope:
        user.role === UserRole.SUPER_ADMIN
          ? { type: 'GLOBAL' }
          : { type: 'MEMBER', teamId: null },
    };
  }

  function memberViewer(
    user: { id: string; role: UserRole; status: UserStatus },
    teamId: string,
  ): OperixViewer {
    return {
      userId: user.id,
      role: user.role,
      status: user.status,
      scope: { type: 'MEMBER', teamId },
    };
  }

  function uniqueToken(): string {
    return `bt4${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }

  function sorted(rows: readonly { messageId: string }[]): string[] {
    return rows.map((row) => row.messageId).sort();
  }

  function first<T>(items: readonly T[]): T {
    const [item] = items;

    if (item === undefined) {
      throw new Error('expected at least one item');
    }

    return item;
  }
});
