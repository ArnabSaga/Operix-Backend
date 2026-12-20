import { HttpStatus } from '@nestjs/common';
import { CONNECT_ERROR_CODE } from '../../../../src/modules/connect/connect.constant';
import { createConnectRealtimeOptions } from '../../../../src/modules/connect/realtime/connect-realtime.options';
import { ConnectSubscriptionService } from '../../../../src/modules/connect/realtime/connect-subscription.service';
import { AppException } from '../../../../src/shared/errors/app.exception';
import type { OperixViewer } from '../../../../src/shared/auth/viewer.interface';
import { UserRole, UserStatus } from '../../../../generated/prisma/enums';

const jestApi = import.meta.jest;

const conversationId = '11111111-1111-4111-8111-111111111111';

const viewer: OperixViewer = {
  userId: 'user-1',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-a' },
};

function createSocketState(
  socketId = 'socket-1',
  subscriptions: string[] = [],
) {
  const socket = {
    id: socketId,
    join: jestApi.fn(() => Promise.resolve()),
    leave: jestApi.fn(() => Promise.resolve()),
    disconnect: jestApi.fn(),
  };

  return {
    state: {
      socket: socket as never,
      userId: 'user-1',
      publicId: 'public-1',
      headers: {},
      subscriptions: new Set(subscriptions),
    },
    socket,
  };
}

function createHarness() {
  const { state, socket } = createSocketState();
  const access = {
    loadReadableConversation: jestApi.fn(() =>
      Promise.resolve({ sequenceCounter: 7n }),
    ),
  };
  const registry = {
    stateFor: jestApi.fn(() => state),
    socketsForUser: jestApi.fn(() => [state]),
    addSubscription: jestApi.fn(),
    removeSubscription: jestApi.fn(() => true),
    emitToUser: jestApi.fn(),
    emitToConversation: jestApi.fn(),
    resolvePublicId: jestApi.fn(() => Promise.resolve('public-1')),
  };
  const typing = { stopAll: jestApi.fn(() => false) };
  const prisma = {
    chatChannel: {
      findMany: jestApi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    },
  };
  const service = new ConnectSubscriptionService(
    prisma as never,
    access as never,
    registry as never,
    typing as never,
    createConnectRealtimeOptions({ maxSubscriptionsPerSocket: 2 }),
  );

  return { service, socket, state, access, registry, typing, prisma };
}

describe('ConnectSubscriptionService', () => {
  it('authorizes through the shared access gate before joining the room', async () => {
    const { service, socket, registry } = createHarness();

    await expect(
      service.subscribe(socket as never, viewer, conversationId),
    ).resolves.toEqual({
      conversationId,
      sequenceCounter: '7',
    });

    expect(socket.join).toHaveBeenCalledWith(`conversation:${conversationId}`);
    expect(registry.addSubscription).toHaveBeenCalledWith(
      'socket-1',
      conversationId,
    );
  });

  it('propagates the privacy-safe denial without joining', async () => {
    const { service, socket, access } = createHarness();
    access.loadReadableConversation.mockRejectedValue(
      new AppException(
        HttpStatus.NOT_FOUND,
        CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
        'Conversation not found.',
      ),
    );

    await expect(
      service.subscribe(socket as never, viewer, conversationId),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
    });
    expect(socket.join).not.toHaveBeenCalled();
  });

  it('refuses a new subscription once the per-socket cap is reached', async () => {
    const { service, socket, state } = createHarness();
    state.subscriptions.add('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    state.subscriptions.add('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

    await expect(
      service.subscribe(socket as never, viewer, conversationId),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.REALTIME_SUBSCRIPTION_LIMIT },
    });
  });

  it('leaves the room on unsubscribe', () => {
    const { service, socket } = createHarness();

    expect(service.unsubscribe(socket as never, conversationId)).toBe(true);
    expect(socket.leave).toHaveBeenCalledWith(`conversation:${conversationId}`);
  });

  it('evicts a revoked member from the conversation and tells the client', async () => {
    const { service, socket, state, registry } = createHarness();
    state.subscriptions.add(conversationId);

    await service.evictFromConversation('user-1', conversationId);

    expect(registry.emitToUser).toHaveBeenCalledWith(
      'user-1',
      'conversation:updated',
      { conversationId, available: false },
    );
    expect(registry.removeSubscription).toHaveBeenCalledWith(
      'socket-1',
      conversationId,
    );
    expect(socket.leave).toHaveBeenCalledWith(`conversation:${conversationId}`);
  });

  it('evicts only Team channels the user is currently subscribed to', async () => {
    const { service, state, registry, prisma } = createHarness();
    state.subscriptions.add(conversationId);
    prisma.chatChannel.findMany.mockResolvedValue([
      { conversation: { publicId: conversationId } },
    ]);

    await expect(
      service.revokeTeamChannels('user-1', 'team-internal-1'),
    ).resolves.toEqual([conversationId]);

    expect(prisma.chatChannel.findMany).toHaveBeenCalledWith({
      where: {
        teamId: 'team-internal-1',
        conversation: { publicId: { in: [conversationId] } },
      },
      select: { conversation: { select: { publicId: true } } },
    });
    expect(registry.removeSubscription).toHaveBeenCalledWith(
      'socket-1',
      conversationId,
    );
  });

  it('closes every connection and reports revoked conversations on account revocation', async () => {
    const { service, socket, state, registry } = createHarness();
    state.subscriptions.add(conversationId);

    await expect(service.revokeUser('user-1')).resolves.toBe(1);

    expect(registry.emitToUser).toHaveBeenCalledWith(
      'user-1',
      'conversation:updated',
      { conversationId, available: false },
    );
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(state.subscriptions.size).toBe(0);
  });

  it('does nothing when the user has no live connection', async () => {
    const { service, registry } = createHarness();
    registry.socketsForUser.mockReturnValue([]);

    await expect(service.revokeUser('user-2')).resolves.toBe(0);
  });
});
