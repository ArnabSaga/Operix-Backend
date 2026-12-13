import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import {
  ChatChannelVisibility,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { assertDisposableTestDatabase } from '../../../support/database/disposable-database-preflight';
import { ChatAccessService } from '../../../../src/modules/connect/chat-access.service';
import { ChatChannelService } from '../../../../src/modules/connect/chat-channel.service';
import { ChatMessageService } from '../../../../src/modules/connect/chat-message.service';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createEventPublisherStub } from '../../../support/connect/event-publisher.stub';
import { createSubscriptionStub } from '../../../support/connect/subscription.stub';

/**
 * CONNECT-R1 — Team-channel ownership, lifecycle and authorization hardening.
 *
 * Runs only against an explicitly acknowledged disposable database. The suite
 * pins the corrected creation owner, the fail-closed behaviour when a Team
 * channel owner loses eligibility, and the absence of an unapproved recovery
 * privilege. The shared Neon database is never contacted.
 */
describe('CONNECT-R1 Team channel ownership', () => {
  let prisma: PrismaService;
  let access: ChatAccessService;
  let channels: ChatChannelService;
  let messages: ChatMessageService;
  let publisher: ReturnType<typeof createEventPublisherStub>;
  let publishConversationAccess: jest.Mock;

  const userIds: string[] = [];
  const teamIds: string[] = [];

  beforeAll(() => {
    const databaseUrl = getTestDatabaseUrl();
    assertDisposableTestDatabase(process.env);

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    access = new ChatAccessService();
    publisher = createEventPublisherStub();
    publishConversationAccess =
      publisherMocks(publisher).publishConversationAccess;
    channels = new ChatChannelService(
      prisma,
      access,
      publisher,
      createSubscriptionStub(),
    );
    messages = new ChatMessageService(prisma, access, publisher);
  });

  afterEach(async () => {
    // Channel visibility/ownership tests create rows that only the owner can
    // see, so cleanup is keyed by the test users and the R1 channel-name prefix.
    await prisma.chatConversation.deleteMany({
      where: {
        OR: [
          { participants: { some: { userId: { in: userIds } } } },
          { channel: { name: { startsWith: 'R1 ' } } },
        ],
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

  describe('creation owner', () => {
    it('assigns a Super Admin-created TEAM channel to the Team Admin', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const teamAdmin = await createUser(UserRole.ADMIN);
      const member = await createUser(UserRole.MEMBER);
      const team = await createTeam(teamAdmin.id);
      await addTeamMember(team.id, member.id);

      const channel = await channels.createChannel(
        viewerFor(superAdmin, { type: 'GLOBAL' }),
        {
          name: 'R1 Super Admin channel',
          visibility: ChatChannelVisibility.TEAM,
          teamId: team.publicId,
        },
      );

      // The response describes the new channel for the creator, who has no
      // channel role and therefore no message access.
      expect(channel.id).toBeDefined();
      expect(channel.owner.id).toBe(teamAdmin.publicId);
      expect(channel.viewerRole).toBeNull();
      expect(channel.participants).toHaveLength(1);
      expect(channel.participants[0]?.user.id).toBe(teamAdmin.publicId);
      expect(channel.participants[0]?.role).toBe(ChatParticipantRole.ADMIN);
      expect(channel.team?.id).toBe(team.publicId);
      expect(channel.sequenceCounter).toBe('0');
      expect(channel.lastReadSequence).toBe('0');
      expect(channel.unreadCount).toBe(0);

      const stored = await prisma.chatChannel.findFirstOrThrow({
        where: { conversation: { publicId: channel.id } },
        select: {
          ownerId: true,
          conversation: {
            select: {
              participants: { select: { userId: true, role: true } },
              readPositions: { select: { userId: true } },
            },
          },
        },
      });

      expect(stored.ownerId).toBe(teamAdmin.id);
      expect(stored.conversation.participants).toEqual([
        { userId: teamAdmin.id, role: ChatParticipantRole.ADMIN },
      ]);
      expect(stored.conversation.readPositions).toEqual([
        { userId: teamAdmin.id },
      ]);

      // The access signal belongs to the owner, never to the non-participant
      // creator.
      expect(publishConversationAccess).toHaveBeenCalledWith(
        teamAdmin.id,
        channel.id,
        true,
      );
      expect(publishConversationAccess).not.toHaveBeenCalledWith(
        superAdmin.id,
        channel.id,
        true,
      );

      // The Super Admin receives no implicit access and cannot self-join.
      await expect(
        channels.getChannel(
          viewerFor(superAdmin, { type: 'GLOBAL' }),
          channel.id,
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });
      await expect(
        channels.joinChannel(
          viewerFor(superAdmin, { type: 'GLOBAL' }),
          channel.id,
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CHANNEL_NOT_JOINABLE },
      });

      const visible = await channels.listChannels(
        viewerFor(superAdmin, { type: 'GLOBAL' }),
        { page: 1, limit: 50, visibility: ChatChannelVisibility.TEAM },
      );
      expect(
        visible.data.find((item) => item.id === channel.id),
      ).toBeUndefined();

      // The operational owner can read and manage the channel.
      const ownerViewer = viewerFor(teamAdmin, {
        type: 'ADMIN',
        teamIds: [team.id],
      });
      const detail = await channels.getChannel(ownerViewer, channel.id);
      expect(detail.viewerRole).toBe(ChatParticipantRole.ADMIN);

      const renamed = await channels.updateChannel(ownerViewer, channel.id, {
        name: 'R1 Super Admin channel renamed',
      });
      expect(renamed.name).toBe('R1 Super Admin channel renamed');

      const withMember = await channels.addParticipant(
        ownerViewer,
        channel.id,
        {
          userId: member.publicId,
        },
      );
      expect(withMember.participants).toHaveLength(2);
    });

    it('refuses creation when the Team Admin cannot own the channel', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const suspendedAdmin = await createUser(
        UserRole.ADMIN,
        UserStatus.SUSPENDED,
      );
      const team = await createTeam(suspendedAdmin.id);
      const name = 'R1 unavailable owner';

      await expect(
        channels.createChannel(viewerFor(superAdmin, { type: 'GLOBAL' }), {
          name,
          visibility: ChatChannelVisibility.TEAM,
          teamId: team.publicId,
        }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CHANNEL_TEAM_ADMIN_UNAVAILABLE },
      });

      // Validation happens before the transaction: no partial channel,
      // participant or read-position row was committed.
      const conversations = await prisma.chatConversation.count({
        where: { channel: { name } },
      });
      expect(conversations).toBe(0);
    });

    it('keeps a Super Admin who is the Team Admin as the owner', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const team = await createTeam(superAdmin.id);

      const channel = await channels.createChannel(
        viewerFor(superAdmin, { type: 'GLOBAL' }),
        {
          name: 'R1 Super Admin is Team Admin',
          visibility: ChatChannelVisibility.TEAM,
          teamId: team.publicId,
        },
      );

      expect(channel.owner.id).toBe(superAdmin.publicId);
      expect(channel.viewerRole).toBe(ChatParticipantRole.ADMIN);
      await expect(
        channels.getChannel(
          viewerFor(superAdmin, { type: 'GLOBAL' }),
          channel.id,
        ),
      ).resolves.toMatchObject({ id: channel.id });
    });

    it('preserves ADMIN Team-channel and non-Team creation behaviour', async () => {
      const admin = await createUser(UserRole.ADMIN);
      const member = await createUser(UserRole.MEMBER);
      const team = await createTeam(admin.id);

      const teamChannel = await channels.createChannel(
        viewerFor(admin, { type: 'ADMIN', teamIds: [team.id] }),
        {
          name: 'R1 admin team channel',
          visibility: ChatChannelVisibility.TEAM,
          teamId: team.publicId,
        },
      );
      expect(teamChannel.owner.id).toBe(admin.publicId);
      expect(teamChannel.viewerRole).toBe(ChatParticipantRole.ADMIN);

      const organization = await channels.createChannel(
        viewerFor(admin, { type: 'ADMIN', teamIds: [team.id] }),
        {
          name: 'R1 organization channel',
          visibility: ChatChannelVisibility.ORGANIZATION,
        },
      );
      expect(organization.owner.id).toBe(admin.publicId);
      expect(organization.team).toBeNull();

      const privateChannel = await channels.createChannel(
        viewerFor(member, { type: 'MEMBER', teamId: null }),
        {
          name: 'R1 private channel',
          visibility: ChatChannelVisibility.PRIVATE,
        },
      );
      expect(privateChannel.owner.id).toBe(member.publicId);
      expect(privateChannel.viewerRole).toBe(ChatParticipantRole.ADMIN);
    });

    it('keeps concurrent Super Admin creations independent and owned', async () => {
      const superAdmin = await createUser(UserRole.SUPER_ADMIN);
      const teamAdmin = await createUser(UserRole.ADMIN);
      const team = await createTeam(teamAdmin.id);

      const created = await Promise.all(
        Array.from({ length: 3 }, (_, index) =>
          channels.createChannel(viewerFor(superAdmin, { type: 'GLOBAL' }), {
            name: `R1 concurrent ${index}`,
            visibility: ChatChannelVisibility.TEAM,
            teamId: team.publicId,
          }),
        ),
      );

      expect(new Set(created.map((channel) => channel.id)).size).toBe(3);
      for (const channel of created) {
        expect(channel.owner.id).toBe(teamAdmin.publicId);
        expect(channel.participants).toHaveLength(1);
      }

      const rows = await prisma.chatChannel.findMany({
        where: {
          teamId: team.id,
          conversation: { publicId: { in: created.map((c) => c.id) } },
        },
        select: { ownerId: true },
      });
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.ownerId === teamAdmin.id)).toBe(true);
    });
  });

  describe('management and revocation', () => {
    it('denies an unrelated Team Admin', async () => {
      const adminA = await createUser(UserRole.ADMIN);
      const adminB = await createUser(UserRole.ADMIN);
      const teamA = await createTeam(adminA.id);
      const teamB = await createTeam(adminB.id);

      const channel = await channels.createChannel(
        viewerFor(adminA, { type: 'ADMIN', teamIds: [teamA.id] }),
        {
          name: 'R1 team A channel',
          visibility: ChatChannelVisibility.TEAM,
          teamId: teamA.publicId,
        },
      );

      await expect(
        channels.updateChannel(
          viewerFor(adminB, { type: 'ADMIN', teamIds: [teamB.id] }),
          channel.id,
          { name: 'R1 hijacked' },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });
    });

    it('fails closed when a Team channel owner loses Team eligibility', async () => {
      const admin = await createUser(UserRole.ADMIN);
      const teamA = await createTeam(admin.id);
      const teamB = await createTeam(admin.id);
      const member = await createUser(UserRole.MEMBER);
      await addTeamMember(teamA.id, member.id);

      const channel = await channels.createChannel(
        viewerFor(admin, { type: 'ADMIN', teamIds: [teamA.id, teamB.id] }),
        {
          name: 'R1 orphaned owner channel',
          visibility: ChatChannelVisibility.TEAM,
          teamId: teamA.publicId,
        },
      );
      await channels.addParticipant(
        viewerFor(admin, { type: 'ADMIN', teamIds: [teamA.id, teamB.id] }),
        channel.id,
        { userId: member.publicId },
      );
      await channels.transferOwnership(
        viewerFor(admin, { type: 'ADMIN', teamIds: [teamA.id, teamB.id] }),
        channel.id,
        { userId: member.publicId },
      );

      // Team transfer revokes read and write immediately. The historical
      // participant row remains but grants nothing.
      await prisma.teamMember.update({
        where: { memberId: member.id },
        data: { teamId: teamB.id },
      });
      const transferred = viewerFor(member, {
        type: 'MEMBER',
        teamId: teamB.id,
      });

      await expect(
        channels.getChannel(transferred, channel.id),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });
      await expect(
        messages.sendMessage(transferred, channel.id, {
          body: 'after transfer',
          clientMessageId: `r1-${randomUUID()}`,
        }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });

      const channelRow = await prisma.chatChannel.findFirstOrThrow({
        where: { conversation: { publicId: channel.id } },
        select: { conversationId: true },
      });
      const staleParticipant = await prisma.chatParticipant.findUniqueOrThrow({
        where: {
          conversationId_userId: {
            conversationId: channelRow.conversationId,
            userId: member.id,
          },
        },
        select: { role: true },
      });
      expect(staleParticipant.role).toBe(ChatParticipantRole.ADMIN);

      // No approved recovery path exists. The Team Admin is still eligible for
      // the Team but is only a MEMBER participant and therefore cannot recover
      // ownership; this is the documented, unapproved permission.
      await expect(
        channels.updateChannel(
          viewerFor(admin, { type: 'ADMIN', teamIds: [teamA.id, teamB.id] }),
          channel.id,
          { name: 'R1 orphan recovery' },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CHANNEL_ADMIN_REQUIRED },
      });

      // A newly appointed Team Admin has no participant row at all, so the read
      // gate rejects management before authorization can be evaluated.
      const nextAdmin = await createUser(UserRole.ADMIN);
      await prisma.team.update({
        where: { id: teamA.id },
        data: { adminId: nextAdmin.id },
      });
      await expect(
        channels.updateChannel(
          viewerFor(nextAdmin, { type: 'ADMIN', teamIds: [teamA.id] }),
          channel.id,
          { name: 'R1 next admin recovery' },
        ),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });
    });
  });

  function publisherMocks(publisher: unknown): {
    publishConversationAccess: jest.Mock;
  } {
    return publisher as { publishConversationAccess: jest.Mock };
  }

  async function createUser(
    role: UserRole,
    status: UserStatus = UserStatus.ACTIVE,
  ) {
    const suffix = randomUUID();
    const user = await prisma.user.create({
      data: {
        id: `connect-r1-${suffix}`,
        publicId: randomUUID(),
        name: `${role} ${suffix.slice(0, 6)}`,
        email: `connect-r1-${suffix}@operix.test`,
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
        name: `Connect R1 Team ${randomUUID().slice(0, 8)}`,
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
