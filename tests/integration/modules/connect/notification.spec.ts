import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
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
import { ChatReadPositionService } from '../../../../src/modules/connect/chat-read-position.service';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import { ConnectEventPublisher } from '../../../../src/modules/connect/realtime/connect-event.publisher';
import type { ConnectSocketRegistry } from '../../../../src/modules/connect/realtime/connect-socket.registry';
import { NotificationService } from '../../../../src/modules/notification/notification.service';
import { PrismaService } from '../../../../src/database/prisma.service';
import { createSubscriptionStub } from '../../../support/connect/subscription.stub';

/**
 * CONNECT-N1 integration coverage.
 *
 * Every claim is made against a real PostgreSQL database: the notification is
 * written by the same transaction that inserts the message, the recipient is
 * derived from stored conversation endpoints, and the Message/Notification
 * coupling is a database fact rather than a mock. The suite runs only against an
 * explicitly acknowledged disposable database; shared Neon and
 * `.env.test.local` are never contacted.
 */
describe('CONNECT-N1 Direct Message notifications', () => {
  let prisma: PrismaService;
  let conversations: ChatConversationService;
  let messages: ChatMessageService;
  let readPositions: ChatReadPositionService;
  let channels: ChatChannelService;
  let notifications: NotificationService;

  const userIds: string[] = [];
  const emitted: {
    target: 'user' | 'conversation';
    room: string;
    event: string;
    payload: unknown;
  }[] = [];

  beforeAll(() => {
    const databaseUrl = getTestDatabaseUrl();
    assertDisposableTestDatabase(process.env);

    prisma = new PrismaService(
      new ConfigService({ database: { url: databaseUrl } }),
    );
    const access = new ChatAccessService();
    const registry = {
      isAttached: () => true,
      resolvePublicId: (userId: string) =>
        prisma.user
          .findUnique({ where: { id: userId }, select: { publicId: true } })
          .then((row) => row?.publicId ?? null),
      emitToConversation: (room: string, event: string, payload: unknown) => {
        emitted.push({ target: 'conversation', room, event, payload });
      },
      emitToUser: (room: string, event: string, payload: unknown) => {
        emitted.push({ target: 'user', room, event, payload });
      },
    } as unknown as ConnectSocketRegistry;
    const publisher = new ConnectEventPublisher(registry);

    conversations = new ChatConversationService(prisma, access, publisher);
    messages = new ChatMessageService(prisma, access, publisher);
    readPositions = new ChatReadPositionService(prisma, access, publisher);
    channels = new ChatChannelService(
      prisma,
      access,
      publisher,
      createSubscriptionStub(),
    );
    notifications = new NotificationService(prisma);
  });

  afterEach(async () => {
    emitted.length = 0;

    if (userIds.length === 0) return;

    // Deleting a conversation cascades to messages, participants and read
    // positions. Notifications cascade from the receiver User row.
    await prisma.chatConversation.deleteMany({
      where: { participants: { some: { userId: { in: userIds } } } },
    });
    await prisma.notification.deleteMany({
      where: {
        OR: [{ receiverId: { in: userIds } }, { actorId: { in: userIds } }],
      },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  describe('notification creation', () => {
    it('creates exactly one notification for the receiving participant', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);

      const result = await messages.sendMessage(
        viewerFor(sender),
        conversation.id,
        { body: 'Confidential body text', clientMessageId: randomUUID() },
      );

      expect(result.created).toBe(true);

      const rows = await prisma.notification.findMany({
        where: { targetId: conversation.internalId },
      });

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        receiverId: recipient.id,
        actorId: sender.id,
        type: 'DIRECT_MESSAGE_RECEIVED',
        title: 'New direct message',
        body: `${sender.name} sent you a direct message.`,
        targetType: 'CHAT_CONVERSATION',
        targetPublicId: conversation.id,
        readAt: null,
        resolvedAt: null,
      });
      expect(rows[0]?.body).not.toContain('Confidential body text');
    });

    it('never notifies the sender', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);

      await messages.sendMessage(viewerFor(sender), conversation.id, {
        body: 'Hello',
        clientMessageId: randomUUID(),
      });

      expect(await countNotifications(sender.id)).toBe(0);
      expect(await countNotifications(recipient.id)).toBe(1);
    });

    it('returns a public conversation target through the existing notification API', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);

      await messages.sendMessage(viewerFor(sender), conversation.id, {
        body: 'Hello',
        clientMessageId: randomUUID(),
      });

      const page = await notifications.listNotifications(viewerFor(recipient), {
        page: 1,
        limit: 20,
      });

      expect(page.meta.total).toBe(1);
      expect(page.data[0]).toMatchObject({
        type: 'DIRECT_MESSAGE_RECEIVED',
        targetType: 'CHAT_CONVERSATION',
        targetId: conversation.id,
        actionState: 'ACTIONABLE',
        isRead: false,
        actor: { id: sender.publicId, name: sender.name },
      });
      expect(JSON.stringify(page)).not.toContain(conversation.internalId);
    });

    it('creates no notification for a channel message', async () => {
      const owner = await createUser(UserRole.SUPER_ADMIN);
      await createUser(UserRole.MEMBER);

      const channel = await channels.createChannel(viewerFor(owner), {
        name: `Ops ${randomUUID().slice(0, 8)}`,
        visibility: ChatChannelVisibility.ORGANIZATION,
      });

      await messages.sendMessage(viewerFor(owner), channel.id, {
        body: 'Channel broadcast',
        clientMessageId: randomUUID(),
      });

      const total = await prisma.notification.count({
        where: { type: 'DIRECT_MESSAGE_RECEIVED' },
      });

      expect(total).toBe(0);
    });
  });

  describe('idempotency and failure', () => {
    it('does not duplicate the notification when the same message is retried', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);
      const clientMessageId = randomUUID();

      const first = await messages.sendMessage(
        viewerFor(sender),
        conversation.id,
        { body: 'Hello', clientMessageId },
      );
      const retry = await messages.sendMessage(
        viewerFor(sender),
        conversation.id,
        { body: 'Hello', clientMessageId },
      );

      expect(first.created).toBe(true);
      expect(retry.created).toBe(false);
      expect(retry.message.id).toBe(first.message.id);
      expect(await countNotifications(recipient.id)).toBe(1);
    });

    it('rejects a clientMessageId reused with different content without a new notification', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);
      const clientMessageId = randomUUID();

      await messages.sendMessage(viewerFor(sender), conversation.id, {
        body: 'First',
        clientMessageId,
      });

      await expect(
        messages.sendMessage(viewerFor(sender), conversation.id, {
          body: 'Second',
          clientMessageId,
        }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.MESSAGE_ID_REUSED },
      });

      expect(await countNotifications(recipient.id)).toBe(1);
    });

    it('writes no notification when the send fails on an inactive counterpart', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);

      await prisma.user.update({
        where: { id: recipient.id },
        data: { status: UserStatus.INACTIVE },
      });

      await expect(
        messages.sendMessage(viewerFor(sender), conversation.id, {
          body: 'Should not be stored',
          clientMessageId: randomUUID(),
        }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_READ_ONLY },
      });

      expect(
        await prisma.chatMessage.count({
          where: { conversationId: conversation.internalId },
        }),
      ).toBe(0);
      expect(await countNotifications(recipient.id)).toBe(0);
    });

    it('concurrent duplicate sends create one message and one notification', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);
      const clientMessageId = randomUUID();

      const attempts = await Promise.allSettled([
        messages.sendMessage(viewerFor(sender), conversation.id, {
          body: 'Race',
          clientMessageId,
        }),
        messages.sendMessage(viewerFor(sender), conversation.id, {
          body: 'Race',
          clientMessageId,
        }),
      ]);

      const fulfilled = attempts.filter(
        (attempt) => attempt.status === 'fulfilled',
      );

      expect(fulfilled).toHaveLength(2);
      expect(
        await prisma.chatMessage.count({
          where: { conversationId: conversation.internalId },
        }),
      ).toBe(1);
      expect(await countNotifications(recipient.id)).toBe(1);
    });
  });

  describe('authorization', () => {
    it('does not let a third user send into a Direct Message they are not part of', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const outsider = await createUser(UserRole.SUPER_ADMIN);
      const conversation = await createDirect(sender, recipient);

      await expect(
        messages.sendMessage(viewerFor(outsider), conversation.id, {
          body: 'Intrusion',
          clientMessageId: randomUUID(),
        }),
      ).rejects.toMatchObject({
        response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      });

      expect(await countNotifications(recipient.id)).toBe(0);
      expect(await countNotifications(outsider.id)).toBe(0);
    });

    it('keeps a notification invisible and unmarkable for another user', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const outsider = await createUser(UserRole.SUPER_ADMIN);
      const conversation = await createDirect(sender, recipient);

      await messages.sendMessage(viewerFor(sender), conversation.id, {
        body: 'Private',
        clientMessageId: randomUUID(),
      });

      const recipientPage = await notifications.listNotifications(
        viewerFor(recipient),
        { page: 1, limit: 20 },
      );
      const outsiderPage = await notifications.listNotifications(
        viewerFor(outsider),
        { page: 1, limit: 20 },
      );

      expect(recipientPage.data).toHaveLength(1);
      expect(outsiderPage.data).toHaveLength(0);

      await expect(
        notifications.markNotificationRead(
          viewerFor(outsider),
          recipientPage.data[0]!.id,
        ),
      ).rejects.toMatchObject({
        response: { code: 'NOTIFICATION_NOT_FOUND' },
      });
    });
  });

  describe('read state', () => {
    it('keeps notification unread state separate from Connect unread messages', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);

      await messages.sendMessage(viewerFor(sender), conversation.id, {
        body: 'Unread for now',
        clientMessageId: randomUUID(),
      });

      expect(await notifications.getUnreadCount(viewerFor(recipient))).toEqual({
        count: 1,
      });

      const page = await notifications.listNotifications(viewerFor(recipient), {
        page: 1,
        limit: 20,
      });
      const marked = await notifications.markNotificationRead(
        viewerFor(recipient),
        page.data[0]!.id,
      );

      expect(marked.isRead).toBe(true);
      expect(await notifications.getUnreadCount(viewerFor(recipient))).toEqual({
        count: 0,
      });

      // Reading the notification does not silently mark the conversation read:
      // the Connect unread counter is a separate domain.
      const stillUnread = await conversations.listConversations(
        viewerFor(recipient),
        { page: 1, limit: 20 },
      );
      expect(
        stillUnread.data.find((item) => item.id === conversation.id)
          ?.unreadCount,
      ).toBe(1);

      // ...and reading the conversation does not mark the notification read
      // retroactively either; the notification stays as explicit history.
      const read = await readPositions.markRead(
        viewerFor(recipient),
        conversation.id,
        { sequence: '1' },
      );
      expect(read.unreadCount).toBe(0);

      const afterConversationRead = await notifications.listNotifications(
        viewerFor(recipient),
        { page: 1, limit: 20 },
      );
      expect(afterConversationRead.data[0]?.isRead).toBe(true);
    });

    it('filters Direct Message notifications by their existing type', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const conversation = await createDirect(sender, recipient);

      await messages.sendMessage(viewerFor(sender), conversation.id, {
        body: 'Hello',
        clientMessageId: randomUUID(),
      });

      const matching = await notifications.listNotifications(
        viewerFor(recipient),
        { page: 1, limit: 20, type: 'DIRECT_MESSAGE_RECEIVED' },
      );
      const nonMatching = await notifications.listNotifications(
        viewerFor(recipient),
        { page: 1, limit: 20, type: 'TASK_ASSIGNED' },
      );

      expect(matching.meta.total).toBe(1);
      expect(nonMatching.meta.total).toBe(0);
    });
  });

  describe('real-time delivery', () => {
    it('delivers the notification event only to the intended recipient', async () => {
      const sender = await createUser(UserRole.SUPER_ADMIN);
      const recipient = await createUser(UserRole.MEMBER);
      const outsourced = await createUser(UserRole.ADMIN);
      const conversation = await createDirect(sender, recipient);

      await messages.sendMessage(viewerFor(sender), conversation.id, {
        body: 'Ping',
        clientMessageId: randomUUID(),
      });

      const delivery = emitted.filter(
        (entry) => entry.event === 'notification:created',
      );

      expect(delivery).toHaveLength(1);
      expect(delivery[0]?.target).toBe('user');
      expect(delivery[0]?.room).toBe(recipient.id);
      expect(delivery[0]?.payload).toMatchObject({
        type: 'DIRECT_MESSAGE_RECEIVED',
        targetType: 'CHAT_CONVERSATION',
        targetId: conversation.id,
        actor: { id: sender.publicId, name: sender.name },
      });
      expect(JSON.stringify(delivery[0]?.payload)).not.toContain(
        conversation.internalId,
      );

      const notDeliveredTo = emitted.filter(
        (entry) =>
          entry.event === 'notification:created' &&
          (entry.room === sender.id || entry.room === outsourced.id),
      );
      expect(notDeliveredTo).toHaveLength(0);
    });
  });

  async function createDirect(
    sender: {
      id: string;
      publicId: string;
      role: UserRole;
      status: UserStatus;
    },
    recipient: {
      id: string;
      publicId: string;
      role: UserRole;
      status: UserStatus;
    },
  ) {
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

    // `id` stays the public UUID used by every Connect API; `internalId` is only
    // used for direct database assertions in this suite.
    return { ...result.conversation, internalId: row.id };
  }

  async function countNotifications(userId: string): Promise<number> {
    return prisma.notification.count({ where: { receiverId: userId } });
  }

  async function createUser(
    role: UserRole,
    status: UserStatus = UserStatus.ACTIVE,
  ) {
    const suffix = randomUUID();
    const user = await prisma.user.create({
      data: {
        id: `connect-n1-${suffix}`,
        publicId: randomUUID(),
        name: `${role} ${suffix.slice(0, 6)}`,
        email: `connect-n1-${suffix}@operix.test`,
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
});
