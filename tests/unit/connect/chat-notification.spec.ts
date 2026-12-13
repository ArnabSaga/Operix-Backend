import { ChatConversationType } from '../../../generated/prisma/enums';
import type { PrismaTransactionClient } from '../../../src/shared/database/transaction-client.type';
import {
  createDirectMessageNotification,
  resolveDirectRecipient,
  type DirectMessageNotificationConversation,
} from '../../../src/modules/connect/chat-notification';
import {
  CONNECT_NOTIFICATION,
  CONNECT_NOTIFICATION_TARGET,
} from '../../../src/modules/connect/connect.constant';

const jestApi = import.meta.jest;
const createdAt = new Date('2026-12-14T10:00:00.000Z');

const conversationPublicId = '11111111-1111-4111-8111-111111111111';
const notificationPublicId = '55555555-5555-4555-8555-555555555555';
const actorPublicId = '33333333-3333-4333-8333-333333333333';

function directConversation(
  overrides: Partial<DirectMessageNotificationConversation> = {},
): DirectMessageNotificationConversation {
  return {
    id: 'conv-1',
    publicId: conversationPublicId,
    type: ChatConversationType.DIRECT,
    directUserOneId: 'member-a',
    directUserTwoId: 'member-b',
    ...overrides,
  };
}

function notificationRow() {
  return {
    publicId: notificationPublicId,
    type: CONNECT_NOTIFICATION.DIRECT_MESSAGE_RECEIVED,
    title: 'New direct message',
    body: 'Member A sent you a direct message.',
    targetType: CONNECT_NOTIFICATION_TARGET.CHAT_CONVERSATION,
    targetPublicId: conversationPublicId,
    readAt: null,
    resolvedAt: null,
    resolution: null,
    createdAt,
    actor: { publicId: actorPublicId, name: 'Member A' },
  };
}

function createTx(row: unknown = notificationRow()) {
  const create = jestApi.fn().mockResolvedValue(row);
  const tx = { notification: { create } } as unknown as PrismaTransactionClient;
  return { tx, create };
}

describe('resolveDirectRecipient', () => {
  it('returns the other endpoint for either participant', () => {
    expect(resolveDirectRecipient(directConversation(), 'member-a')).toBe(
      'member-b',
    );
    expect(resolveDirectRecipient(directConversation(), 'member-b')).toBe(
      'member-a',
    );
  });

  it('fails closed when the sender is not a conversation endpoint', () => {
    expect(() =>
      resolveDirectRecipient(directConversation(), 'member-c'),
    ).toThrow(/not an endpoint/);
  });

  it('fails closed for a malformed DIRECT conversation', () => {
    expect(() =>
      resolveDirectRecipient(
        directConversation({ directUserTwoId: null }),
        'member-a',
      ),
    ).toThrow(/missing a conversation endpoint/);

    expect(() =>
      resolveDirectRecipient(
        directConversation({ directUserTwoId: 'member-a' }),
        'member-a',
      ),
    ).toThrow(/distinct/);
  });
});

describe('createDirectMessageNotification', () => {
  it('creates one notification for the recipient and never for the sender', async () => {
    const { tx, create } = createTx();

    const result = await createDirectMessageNotification(tx, {
      conversation: directConversation(),
      actor: { id: 'member-a', name: 'Member A' },
    });

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: {
        receiverId: 'member-b',
        actorId: 'member-a',
        type: 'DIRECT_MESSAGE_RECEIVED',
        title: 'New direct message',
        body: 'Member A sent you a direct message.',
        targetType: 'CHAT_CONVERSATION',
        targetId: 'conv-1',
        targetPublicId: conversationPublicId,
      },
      select: expect.anything() as object,
    });
    expect(result?.recipientId).toBe('member-b');
  });

  it('persists identity-safe target references and no message text', async () => {
    const { tx, create } = createTx();

    const result = await createDirectMessageNotification(tx, {
      conversation: directConversation(),
      actor: { id: 'member-a', name: 'Member A' },
    });

    expect(create).toHaveBeenCalledWith({
      data: {
        receiverId: 'member-b',
        actorId: 'member-a',
        type: 'DIRECT_MESSAGE_RECEIVED',
        title: 'New direct message',
        body: 'Member A sent you a direct message.',
        targetType: 'CHAT_CONVERSATION',
        targetId: 'conv-1',
        targetPublicId: conversationPublicId,
      },
      select: expect.anything() as object,
    });
    expect(JSON.stringify(result?.notification)).not.toContain('conv-1');
    expect(result?.notification).toMatchObject({
      id: notificationPublicId,
      type: 'DIRECT_MESSAGE_RECEIVED',
      targetType: 'CHAT_CONVERSATION',
      targetId: conversationPublicId,
      actionState: 'ACTIONABLE',
      isRead: false,
      actor: { id: actorPublicId, name: 'Member A' },
    });
  });

  it('does not create a notification for a channel conversation', async () => {
    const { tx, create } = createTx();

    const result = await createDirectMessageNotification(tx, {
      conversation: directConversation({ type: ChatConversationType.CHANNEL }),
      actor: { id: 'member-a', name: 'Member A' },
    });

    expect(result).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses to derive a recipient from a client-supplied identity', async () => {
    const { tx, create } = createTx();

    await expect(
      createDirectMessageNotification(tx, {
        conversation: directConversation(),
        actor: { id: 'attacker', name: 'Attacker' },
      }),
    ).rejects.toThrow(/not an endpoint/);

    expect(create).not.toHaveBeenCalled();
  });
});
