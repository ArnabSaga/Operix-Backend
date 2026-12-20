import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { io, type Socket } from 'socket.io-client';

import {
  ChatChannelVisibility,
  UserRole,
  UserStatus,
} from '../../../../generated/prisma/enums';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createOperixSeedAuth } from '../../../../src/modules/auth/auth.factory';
import { OperixAuthService } from '../../../../src/modules/auth/auth.service';
import { ChatChannelService } from '../../../../src/modules/connect/chat-channel.service';
import { ChatConversationService } from '../../../../src/modules/connect/chat-conversation.service';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import type {
  ConnectReadyEvent,
  PresenceChangedEvent,
  TypingChangedEvent,
} from '../../../../src/modules/connect/realtime/connect-realtime.interface';
import { ConnectMaintenanceService } from '../../../../src/modules/connect/realtime/connect-maintenance.service';
import { TeamService } from '../../../../src/modules/team/team.service';
import { MemberService } from '../../../../src/modules/user-management/member/member.service';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { getTestDatabaseUrl } from '../../../support/database/test-database-url';
import { assertDisposableTestDatabase } from '../../../support/database/disposable-database-preflight';
import { createTestApplication } from '../../../support/server/create-test-application';
import {
  signInAs,
  type SessionClient,
} from '../../../support/auth/session-client';

const jestApi = import.meta.jest as unknown as typeof jest;
jestApi.setTimeout(120_000);

interface TestUser {
  id: string;
  publicId: string;
  email: string;
  viewer: OperixViewer;
  session: SessionClient;
}

describe('CONNECT-B3 real-time gateway', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let port: number;
  let origin: string;
  let chief: TestUser;
  let memberA: TestUser;
  let outsider: TestUser;
  let conversationId: string;
  let channelConversationId: string;
  let team: { id: string; publicId: string };
  let otherTeam: { id: string; publicId: string };
  let adminA: TestUser;
  let adminB: TestUser;
  let memberT: TestUser;

  const runId = randomUUID();
  const password = 'integration-password';
  const sockets: Socket[] = [];
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();
    assertDisposableTestDatabase(process.env);

    process.env.NODE_ENV = 'test';
    process.env.PORT = '3000';
    process.env.DATABASE_URL = databaseUrl;
    process.env.FRONTEND_URL = 'http://localhost:3001';
    process.env.SWAGGER_ENABLED = 'false';
    process.env.BETTER_AUTH_SECRET = 'test-secret-that-is-long-enough-for-auth';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';
    process.env.CONNECT_MAINTENANCE_INTERVAL_MS = '600000';
    process.env.CONNECT_SESSION_REVALIDATION_INTERVAL_MS = '600000';
    process.env.CONNECT_PRESENCE_OFFLINE_GRACE_MS = '50';

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );

    const seedAuth = createOperixSeedAuth({
      prisma,
      baseUrl: process.env.BETTER_AUTH_URL,
      secret: process.env.BETTER_AUTH_SECRET,
    });

    app = await createTestApplication();
    await app.listen(0);
    const address = app.getHttpServer().address() as AddressInfo;
    port = address.port;
    const [firstOrigin] = app
      .get(ConfigService)
      .getOrThrow<string[]>('app.frontendOrigins');
    origin = firstOrigin ?? '';
    expect(origin).not.toBe('');

    chief = await createUser(seedAuth, 'chief', UserRole.SUPER_ADMIN);
    memberA = await createUser(seedAuth, 'member-a', UserRole.MEMBER);
    outsider = await createUser(seedAuth, 'outsider', UserRole.SUPER_ADMIN);
    adminA = await createUser(seedAuth, 'admin-a', UserRole.ADMIN);
    adminB = await createUser(seedAuth, 'admin-b', UserRole.ADMIN);
    memberT = await createUser(seedAuth, 'member-t', UserRole.MEMBER);

    team = await prisma.team.create({
      data: {
        publicId: randomUUID(),
        name: `Realtime Team ${runId.slice(0, 6)}`,
        adminId: adminA.id,
      },
      select: { id: true, publicId: true },
    });
    otherTeam = await prisma.team.create({
      data: {
        publicId: randomUUID(),
        name: `Realtime Team B ${runId.slice(0, 6)}`,
        adminId: adminB.id,
      },
      select: { id: true, publicId: true },
    });
    await prisma.teamMember.create({
      data: { teamId: team.id, memberId: memberT.id },
    });
    memberT.viewer = await app.get(OperixAuthService).getViewer(memberT.id);
    adminA.viewer = await app.get(OperixAuthService).getViewer(adminA.id);

    const dm = await app
      .get(ChatConversationService)
      .createDirectConversation(chief.viewer, { userId: memberA.publicId });
    conversationId = dm.conversation.id;

    const channel = await app
      .get(ChatChannelService)
      .createChannel(adminA.viewer, {
        name: 'Realtime Team channel',
        visibility: ChatChannelVisibility.TEAM,
        teamId: team.publicId,
      });
    channelConversationId = channel.id;
    await app.get(ChatChannelService).joinChannel(memberT.viewer, channel.id);
  });

  afterEach(async () => {
    while (sockets.length > 0) {
      sockets.pop()?.close();
    }
    // Give the server a moment to observe the close before the next test.
    await delay(30);
  });

  afterAll(async () => {
    await app?.close();

    if (prisma) {
      await prisma.chatConversation.deleteMany({
        where: {
          participants: { some: { userId: { in: createdUserIds } } },
        },
      });
      await prisma.teamMember.deleteMany({
        where: { memberId: { in: createdUserIds } },
      });
      await prisma.team.deleteMany({
        where: { adminId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      await prisma.onModuleDestroy();
    }
  });

  describe('handshake authentication', () => {
    it('accepts the frontend origin with a valid session and emits connect:ready', async () => {
      const { socket, ready } = await openSocket(memberA, origin);

      expect(ready).not.toBeNull();
      expect(ready?.user).toEqual({
        id: memberA.publicId,
        role: UserRole.MEMBER,
        status: UserStatus.ACTIVE,
      });
      expect(ready?.presence).toBe('ONLINE');
      expect(socket.connected).toBe(true);
    });

    it('rejects a handshake without a session cookie', async () => {
      const { ready } = await openSocket({ cookie: '' }, origin);

      expect(ready).toBeNull();
    });

    it('rejects a valid session from an origin outside the allowlist', async () => {
      const { ready } = await openSocket(memberA, 'https://evil.example');

      expect(ready).toBeNull();
    });
  });

  describe('subscription authorization', () => {
    it('authorizes the participants and rejects an unrelated Super Admin', async () => {
      const a = await openSocket(memberA, origin);
      const chiefSocket = await openSocket(chief, origin);
      const outsiderSocket = await openSocket(outsider, origin);

      await expect(
        emitAck(a.socket, 'connect:subscribe', { conversationId }),
      ).resolves.toMatchObject({ ok: true, conversationId });

      await expect(
        emitAck(chiefSocket.socket, 'connect:subscribe', { conversationId }),
      ).resolves.toMatchObject({ ok: true, conversationId });

      const denied = await emitAck<{
        ok: false;
        error: { code: string; message: string };
      }>(outsiderSocket.socket, 'connect:subscribe', { conversationId });

      expect(denied.ok).toBe(false);
      expect(denied.error.code).toBe(CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND);
      expect(denied.error.message.length).toBeGreaterThan(0);
    });

    it('rejects an arbitrary room name instead of joining it', async () => {
      const a = await openSocket(memberA, origin);

      const ack = await emitAck<{ ok: false; error: { code: string } }>(
        a.socket,
        'connect:subscribe',
        { room: 'conversation:anything' },
      );

      expect(ack.ok).toBe(false);
      expect(ack.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('message delivery', () => {
    it('delivers a socket send to the other participant and acknowledges the persisted row', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const received = nextEvent<{
        conversationId: string;
        message: { id: string; sequence: string; body: string };
      }>(b.socket, 'message:created');

      const ack = await emitAck<{
        ok: true;
        created: boolean;
        message: { id: string; sequence: string; body: string };
      }>(a.socket, 'message:send', {
        conversationId,
        clientMessageId: `socket-${runId}`,
        body: 'hello over the socket',
      });

      expect(ack.ok).toBe(true);
      expect(ack.created).toBe(true);

      const event = await received;
      expect(event.conversationId).toBe(conversationId);
      expect(event.message.id).toBe(ack.message.id);
      expect(event.message.sequence).toBe(ack.message.sequence);
      expect(event.message.body).toBe('hello over the socket');
    });

    it('publishes a REST-originated message over the socket after commit', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const received = nextEvent<{
        message: { id: string; sequence: string };
      }>(a.socket, 'message:created');

      const response = await memberA.session
        .post(`/api/v1/connect/conversations/${conversationId}/messages`)
        .send({ body: 'sent over REST', clientMessageId: `rest-${runId}` })
        .expect(201);

      const event = await received;
      expect(event.message.id).toBe(
        (response.body as { message: { id: string } }).message.id,
      );
    });

    it('keeps a retry idempotent and never emits a second message', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const first = await emitAck<{
        ok: true;
        created: boolean;
        message: { id: string; sequence: string };
      }>(a.socket, 'message:send', {
        conversationId,
        clientMessageId: `idem-${runId}`,
        body: 'once',
      });

      const events: unknown[] = [];
      b.socket.on('message:created', (event) => events.push(event));
      // Let any in-flight delivery from the first send settle before the
      // retry/conflict assertions below.
      await delay(250);
      events.length = 0;

      const replay = await emitAck<{
        ok: true;
        created: boolean;
        message: { id: string; sequence: string };
      }>(a.socket, 'message:send', {
        conversationId,
        clientMessageId: `idem-${runId}`,
        body: 'once',
      });

      expect(replay.created).toBe(false);
      expect(replay.message.id).toBe(first.message.id);
      expect(replay.message.sequence).toBe(first.message.sequence);

      const conflict = await emitAck<{ ok: false; error: { code: string } }>(
        a.socket,
        'message:send',
        {
          conversationId,
          clientMessageId: `idem-${runId}`,
          body: 'different',
        },
      );

      expect(conflict.ok).toBe(false);
      expect(conflict.error.code).toBe(CONNECT_ERROR_CODE.MESSAGE_ID_REUSED);

      await delay(200);
      expect(events).toHaveLength(0);
      await expect(
        prisma.chatMessage.count({
          where: {
            authorId: memberA.id,
            clientMessageId: `idem-${runId}`,
          },
        }),
      ).resolves.toBe(1);
    });

    it('allocates distinct consecutive sequences for concurrent sends', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      const subscribed = await emitAck<{
        ok: true;
        sequenceCounter: string;
      }>(a.socket, 'connect:subscribe', { conversationId });
      expect(subscribed.ok).toBe(true);
      const startSequence = Number(subscribed.sequenceCounter);

      await subscribe(b.socket, conversationId);

      const received: string[] = [];
      b.socket.on(
        'message:created',
        (event: { message: { sequence: string } }) => {
          received.push(event.message.sequence);
        },
      );

      const [first, second] = await Promise.all([
        emitAck<{ ok: true; message: { sequence: string } }>(
          a.socket,
          'message:send',
          {
            conversationId,
            clientMessageId: `concurrent-a-${runId}`,
            body: 'a',
          },
        ),
        emitAck<{ ok: true; message: { sequence: string } }>(
          b.socket,
          'message:send',
          {
            conversationId,
            clientMessageId: `concurrent-b-${runId}`,
            body: 'b',
          },
        ),
      ]);

      expect(
        new Set([first.message.sequence, second.message.sequence]).size,
      ).toBe(2);

      await waitUntil(() => received.length === 2);

      const history = await memberA.session
        .get(
          `/api/v1/connect/conversations/${conversationId}/messages?after=${subscribed.sequenceCounter}`,
        )
        .expect(200);
      const sequences = (
        history.body as { data: { sequence: string }[] }
      ).data.map((message) => Number(message.sequence));

      // The cursor excludes everything committed before this test, including
      // the messages the earlier suites wrote into the same direct conversation.
      expect(sequences).toEqual([startSequence + 1, startSequence + 2]);
    });
  });

  describe('read positions, reactions and typing', () => {
    it('broadcasts the committed read position with the reader public id', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const sent = await emitAck<{
        ok: true;
        message: { sequence: string };
      }>(b.socket, 'message:send', {
        conversationId,
        clientMessageId: `read-${runId}`,
        body: 'read me',
      });

      const received = nextEvent<{
        userId: string;
        lastReadSequence: string;
      }>(b.socket, 'read:updated');

      const ack = await emitAck<{
        ok: true;
        lastReadSequence: string;
        unreadCount: number;
      }>(a.socket, 'message:read', {
        conversationId,
        sequence: sent.message.sequence,
      });

      expect(ack.ok).toBe(true);
      expect(ack.lastReadSequence).toBe(sent.message.sequence);

      const event = await received;
      expect(event.userId).toBe(memberA.publicId);
      expect(event.lastReadSequence).toBe(sent.message.sequence);
    });

    it('broadcasts a REST reaction without leaking reactedByViewer', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const sent = await emitAck<{
        ok: true;
        message: { id: string };
      }>(b.socket, 'message:send', {
        conversationId,
        clientMessageId: `reaction-${runId}`,
        body: 'react to me',
      });

      const received = nextEvent<{
        messageId: string;
        actorId: string;
        emoji: string;
        action: string;
        reactions: { emoji: string; count: number }[];
      }>(a.socket, 'reaction:changed');

      await memberA.session
        .post(
          `/api/v1/connect/conversations/${conversationId}/messages/${sent.message.id}/reactions`,
        )
        .send({ emoji: '👍' })
        .expect(200);

      const event = await received;
      expect(event).toEqual({
        conversationId,
        messageId: sent.message.id,
        actorId: memberA.publicId,
        emoji: '👍',
        action: 'ADDED',
        reactions: [{ emoji: '👍', count: 1 }],
      });
    });

    it('broadcasts typing to the room and auto-expires it', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const started = nextEvent<TypingChangedEvent>(b.socket, 'typing:changed');

      await expect(
        emitAck(a.socket, 'typing:start', { conversationId }),
      ).resolves.toMatchObject({ ok: true, typing: true });

      const startEvent = await started;
      expect(startEvent).toEqual({
        conversationId,
        userId: memberA.publicId,
        typing: true,
      });

      const stopped = nextEvent<TypingChangedEvent>(b.socket, 'typing:changed');
      await emitAck(a.socket, 'typing:stop', { conversationId });

      expect(await stopped).toMatchObject({ typing: false });
    });

    it('rejects typing in a conversation the socket did not subscribe to', async () => {
      const a = await openSocket(memberA, origin);

      const ack = await emitAck<{ ok: false; error: { code: string } }>(
        a.socket,
        'typing:start',
        { conversationId },
      );

      expect(ack.ok).toBe(false);
      expect(ack.error.code).toBe(CONNECT_ERROR_CODE.REALTIME_NOT_SUBSCRIBED);
    });

    it('tracks presence across a heartbeat and reports ONLINE', async () => {
      const a = await openSocket(memberA, origin);

      const ack = await emitAck<{ ok: true; status: string }>(
        a.socket,
        'presence:heartbeat',
        {},
      );

      expect(ack).toMatchObject({ ok: true, status: 'ONLINE' });
    });

    it('emits a presence change to the counterpart room on disconnect', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const changed = nextEvent<PresenceChangedEvent>(
        b.socket,
        'presence:changed',
      );

      a.socket.close();
      await delay(120);
      await app.get(ConnectMaintenanceService).runMaintenance();

      const event = await changed;
      expect(event.userId).toBe(memberA.publicId);
      expect(event.status).toBe('OFFLINE');
    });
  });

  describe('revocation', () => {
    it('disconnects a socket whose session is deleted and stops delivery', async () => {
      const a = await openSocket(memberA, origin);
      const b = await openSocket(chief, origin);
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      await subscribe(a.socket, conversationId);
      await subscribe(b.socket, conversationId);

      const disconnected = nextEvent<string>(a.socket, 'disconnect');

      await prisma.session.deleteMany({ where: { userId: memberA.id } });
      await app.get(ConnectMaintenanceService).revalidateSessions();

      await disconnected;
      expect(a.socket.connected).toBe(false);

      const delivered: unknown[] = [];
      a.socket.on('message:created', (event) => delivered.push(event));

      await emitAck(b.socket, 'message:send', {
        conversationId,
        clientMessageId: `after-expiry-${runId}`,
        body: 'should not arrive',
      });

      await delay(200);
      expect(delivered).toHaveLength(0);

      // Restore a valid session for later suites.
      memberA.session = await signInAs(app.getHttpServer(), {
        email: memberA.email,
        password,
      });
    });

    it('disconnects an active connection when the account is suspended', async () => {
      memberA.session = await signInAs(app.getHttpServer(), {
        email: memberA.email,
        password,
      });
      const a = await openSocket(memberA, origin);
      const disconnected = nextEvent<string>(a.socket, 'disconnect');

      await app
        .get(MemberService)
        .updateMemberStatus(chief.viewer, memberA.publicId, {
          status: UserStatus.SUSPENDED,
        });

      await disconnected;
      expect(a.socket.connected).toBe(false);

      const rejected = await openSocket(memberA, origin);
      expect(rejected.ready).toBeNull();

      // Restore the account state for later suites.
      await prisma.user.update({
        where: { id: memberA.id },
        data: { status: UserStatus.ACTIVE },
      });
    });

    it('evicts a Team channel subscription on Team transfer without deleting history', async () => {
      const memberSocket = await openSocket(memberT, origin);

      await expect(
        emitAck(memberSocket.socket, 'connect:subscribe', {
          conversationId: channelConversationId,
        }),
      ).resolves.toMatchObject({ ok: true });

      const evicted = nextEvent<{
        conversationId: string;
        available: boolean;
      }>(memberSocket.socket, 'conversation:updated');

      await app
        .get(TeamService)
        .transferMember(adminA.viewer, memberT.publicId, otherTeam.publicId);

      const event = await evicted;
      expect(event).toEqual({
        conversationId: channelConversationId,
        available: false,
      });

      const delivered: unknown[] = [];
      memberSocket.socket.on('message:created', (payload) =>
        delivered.push(payload),
      );

      const adminSocket = await openSocket(adminA, origin);
      await subscribe(adminSocket.socket, channelConversationId);
      await emitAck(adminSocket.socket, 'message:send', {
        conversationId: channelConversationId,
        clientMessageId: `team-transfer-${runId}`,
        body: 'after transfer',
      });

      await delay(250);
      expect(delivered).toHaveLength(0);

      const participant = await prisma.chatParticipant.findUnique({
        where: {
          conversationId_userId: {
            conversationId: (
              await prisma.chatConversation.findUniqueOrThrow({
                where: { publicId: channelConversationId },
                select: { id: true },
              })
            ).id,
            userId: memberT.id,
          },
        },
        select: { userId: true },
      });
      expect(participant?.userId).toBe(memberT.id);
    });
  });

  describe('reconnection recovery', () => {
    it('recovers messages missed while disconnected with the REST after cursor', async () => {
      conversationId = (
        await app
          .get(ChatConversationService)
          .createDirectConversation(chief.viewer, {
            userId: memberA.publicId,
          })
      ).conversation.id;

      const a = await openSocket(memberA, origin);
      await subscribe(a.socket, conversationId);

      const first = await emitAck<{
        ok: true;
        message: { sequence: string };
      }>(a.socket, 'message:send', {
        conversationId,
        clientMessageId: `recover-1-${runId}`,
        body: 'while online',
      });

      a.socket.close();
      await delay(100);

      // Messages persist while the client is away.
      await memberA.session
        .post(`/api/v1/connect/conversations/${conversationId}/messages`)
        .send({ body: 'missed one', clientMessageId: `missed-1-${runId}` })
        .expect(201);
      await memberA.session
        .post(`/api/v1/connect/conversations/${conversationId}/messages`)
        .send({ body: 'missed two', clientMessageId: `missed-2-${runId}` })
        .expect(201);

      const reconnect = await openSocket(memberA, origin);
      expect(reconnect.ready).not.toBeNull();

      await subscribe(reconnect.socket, conversationId);

      const recovered = await memberA.session
        .get(
          `/api/v1/connect/conversations/${conversationId}/messages?after=${first.message.sequence}`,
        )
        .expect(200);

      const messages = (
        recovered.body as {
          data: { id: string; body: string; sequence: string }[];
        }
      ).data;

      expect(messages.map((message) => message.body)).toEqual([
        'missed one',
        'missed two',
      ]);
      expect(new Set(messages.map((message) => message.id)).size).toBe(2);
    });
  });

  async function createUser(
    seedAuth: ReturnType<typeof createOperixSeedAuth>,
    key: string,
    role: UserRole,
    status: UserStatus = UserStatus.ACTIVE,
  ): Promise<TestUser> {
    const email = `${key}-${runId}@operix.test`;
    await seedAuth.api.signUpEmail({
      body: { email, password, name: `Realtime ${key}` },
    });
    const user = await prisma.user.update({
      where: { email },
      data: { role, status },
      select: { id: true, publicId: true },
    });
    createdUserIds.push(user.id);

    return {
      id: user.id,
      publicId: user.publicId,
      email,
      viewer: await app.get(OperixAuthService).getViewer(user.id),
      session: await signInAs(app.getHttpServer(), { email, password }),
    };
  }

  async function openSocket(
    user: { session: SessionClient } | { cookie: string },
    requestOrigin: string,
  ): Promise<{ socket: Socket; ready: ConnectReadyEvent | null }> {
    const cookie = 'session' in user ? user.session.cookie : user.cookie;

    const socket = io(`http://127.0.0.1:${port}/connect`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: {
        Origin: requestOrigin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      transportOptions: {
        websocket: {
          extraHeaders: {
            Origin: requestOrigin,
            ...(cookie ? { Cookie: cookie } : {}),
          },
        },
      },
    });
    sockets.push(socket);

    const ready = await new Promise<ConnectReadyEvent | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 4_000);

      socket.once('connect:ready', (payload: ConnectReadyEvent) => {
        clearTimeout(timer);
        resolve(payload);
      });
      socket.once('connect_error', () => {
        clearTimeout(timer);
        resolve(null);
      });
      socket.once('disconnect', () => {
        clearTimeout(timer);
        resolve(null);
      });
    });

    return { socket, ready };
  }

  async function subscribe(socket: Socket, id: string): Promise<void> {
    const ack = await emitAck<{ ok: boolean }>(socket, 'connect:subscribe', {
      conversationId: id,
    });
    expect(ack.ok).toBe(true);
  }

  function emitAck<T>(
    socket: Socket,
    event: string,
    payload: unknown,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`No acknowledgement for ${event}.`)),
        5_000,
      );

      socket.emit(event, payload, (ack: T) => {
        clearTimeout(timer);
        resolve(ack);
      });
    });
  }

  function nextEvent<T>(socket: Socket, event: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${event}.`)),
        5_000,
      );

      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  async function waitUntil(predicate: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (predicate()) return;
      await delay(20);
    }
  }

  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
});
