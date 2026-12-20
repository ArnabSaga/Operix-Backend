import { UserRole, UserStatus } from '../../../../generated/prisma/enums';
import type { ChatMessageResponse } from '../../../../src/modules/connect/connect.interface';
import { ConnectEventPublisher } from '../../../../src/modules/connect/realtime/connect-event.publisher';

const jestApi = import.meta.jest;

const message: ChatMessageResponse = {
  id: '44444444-4444-4444-8444-444444444444',
  conversationId: '11111111-1111-4111-8111-111111111111',
  sequence: '3',
  body: 'Hello',
  author: {
    id: 'public-author',
    name: 'Author',
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
  },
  clientMessageId: 'client-1',
  createdAt: '2026-12-14T00:00:00.000Z',
  reactions: [{ emoji: '👍', count: 1, reactedByViewer: true }],
};

function createHarness(attached = true) {
  const registry = {
    isAttached: jestApi.fn(() => attached),
    emitToConversation: jestApi.fn(),
    emitToUser: jestApi.fn(),
    resolvePublicId: jestApi.fn(() =>
      Promise.resolve('public-actor'),
    ) as jest.Mock,
  };
  return { publisher: new ConnectEventPublisher(registry as never), registry };
}

describe('ConnectEventPublisher', () => {
  it('is inert when no transport is attached', async () => {
    const { publisher, registry } = createHarness(false);

    await expect(
      publisher.publishMessageCreated(message.conversationId, message),
    ).resolves.toBeUndefined();
    expect(registry.emitToConversation).not.toHaveBeenCalled();
  });

  it('emits a committed message without a viewer-specific reaction view', async () => {
    const { publisher, registry } = createHarness();

    await publisher.publishMessageCreated(message.conversationId, message);

    expect(registry.emitToConversation).toHaveBeenCalledWith(
      message.conversationId,
      'message:created',
      {
        conversationId: message.conversationId,
        message: { ...message, reactions: [] },
      },
    );
  });

  it('emits the stored read position with a public reader id', async () => {
    const { publisher, registry } = createHarness();

    await publisher.publishReadUpdated(message.conversationId, 'internal-1', {
      lastReadSequence: '9',
      lastReadAt: '2026-12-14T00:00:00.000Z',
    });

    expect(registry.emitToConversation).toHaveBeenCalledWith(
      message.conversationId,
      'read:updated',
      {
        conversationId: message.conversationId,
        userId: 'public-actor',
        lastReadSequence: '9',
        lastReadAt: '2026-12-14T00:00:00.000Z',
      },
    );
  });

  it('emits a viewer-neutral reaction payload', async () => {
    const { publisher, registry } = createHarness();

    await publisher.publishReactionChanged({
      conversationPublicId: message.conversationId,
      messageId: message.id,
      actorUserId: 'internal-1',
      emoji: '👍',
      action: 'ADDED',
      reactions: [{ emoji: '👍', count: 2, reactedByViewer: true }],
    });

    expect(registry.emitToConversation).toHaveBeenCalledWith(
      message.conversationId,
      'reaction:changed',
      {
        conversationId: message.conversationId,
        messageId: message.id,
        actorId: 'public-actor',
        emoji: '👍',
        action: 'ADDED',
        reactions: [{ emoji: '👍', count: 2 }],
      },
    );
  });

  it('delivers a notification only to the intended receiver', async () => {
    const { publisher, registry } = createHarness();
    const notification = {
      id: 'notif-public',
      type: 'DIRECT_MESSAGE_RECEIVED',
      title: 'New direct message',
      body: 'Member A sent you a direct message.',
      targetType: 'CHAT_CONVERSATION',
      targetId: '11111111-1111-4111-8111-111111111111',
      readAt: null,
      resolvedAt: null,
      resolution: null,
      actionState: 'ACTIONABLE' as const,
      createdAt: new Date('2026-12-14T00:00:00.000Z'),
      isRead: false as const,
      actor: { id: 'public-actor', name: 'Member A' },
    };

    await publisher.publishNotificationCreated(
      'internal-receiver',
      notification,
    );

    expect(registry.emitToUser).toHaveBeenCalledTimes(1);
    expect(registry.emitToUser).toHaveBeenCalledWith(
      'internal-receiver',
      'notification:created',
      notification,
    );
    expect(registry.emitToConversation).not.toHaveBeenCalled();
  });

  it('does not emit a notification when the transport is detached', async () => {
    const { publisher, registry } = createHarness(false);

    await publisher.publishNotificationCreated('internal-receiver', {
      id: 'notif-public',
    } as never);

    expect(registry.emitToUser).not.toHaveBeenCalled();
  });

  it('tells one user when a conversation becomes unavailable', async () => {
    const { publisher, registry } = createHarness();

    await publisher.publishConversationAccess(
      'user-1',
      message.conversationId,
      false,
    );

    expect(registry.emitToUser).toHaveBeenCalledWith(
      'user-1',
      'conversation:updated',
      { conversationId: message.conversationId, available: false },
    );
  });

  it('skips an event when the actor cannot be resolved to a public id', async () => {
    const { publisher, registry } = createHarness();
    registry.resolvePublicId.mockResolvedValue(null);

    await publisher.publishReadUpdated(message.conversationId, 'internal-1', {
      lastReadSequence: '9',
      lastReadAt: '2026-12-14T00:00:00.000Z',
    });

    expect(registry.emitToConversation).not.toHaveBeenCalled();
  });
});
