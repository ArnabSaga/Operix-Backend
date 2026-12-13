import { ConnectSocketRegistry } from '../../../../src/modules/connect/realtime/connect-socket.registry';
import type { ConnectSocketState } from '../../../../src/modules/connect/realtime/connect-socket.registry';

const jestApi = import.meta.jest;

function socket(id: string) {
  return {
    id,
    leave: jestApi.fn(() => Promise.resolve()),
    disconnect: jestApi.fn(),
    emit: jestApi.fn(),
    to: jestApi.fn(() => ({ emit: jestApi.fn() })),
  };
}

function state(
  socketId: string,
  userId = 'user-1',
  publicId = 'public-1',
): ConnectSocketState {
  return {
    socket: socket(socketId) as never,
    userId,
    publicId,
    headers: {},
    subscriptions: new Set<string>(),
  };
}

function createHarness() {
  const prisma = {
    user: {
      findUnique: jestApi.fn(() =>
        Promise.resolve({ publicId: 'public-from-db' }),
      ),
    },
  };
  return { registry: new ConnectSocketRegistry(prisma as never), prisma };
}

describe('ConnectSocketRegistry', () => {
  it('tracks connections per user and removes them on disconnect', () => {
    const { registry } = createHarness();

    registry.register(state('socket-1'));
    registry.register(state('socket-2'));

    expect(registry.countConnections('user-1')).toBe(2);
    expect(registry.socketsForUser('user-1')).toHaveLength(2);

    registry.unregister('socket-1');
    expect(registry.countConnections('user-1')).toBe(1);

    registry.unregister('socket-2');
    expect(registry.countConnections('user-1')).toBe(0);
    expect(registry.userIds()).toEqual([]);
  });

  it('tracks subscriptions and remembers rooms after the last socket closes', () => {
    const { registry } = createHarness();
    registry.register(state('socket-1'));

    registry.addSubscription('socket-1', 'conv-1');
    expect(registry.roomsOfUser('user-1')).toEqual(
      new Set(['conversation:conv-1']),
    );

    registry.unregister('socket-1');

    // The OFFLINE transition still needs to reach the remaining occupants of
    // the rooms the user was in.
    expect(registry.roomsOfUser('user-1')).toEqual(
      new Set(['conversation:conv-1']),
    );

    registry.forgetUserRooms('user-1');
    expect(registry.roomsOfUser('user-1').size).toBe(0);
  });

  it('removes only the requested subscription', () => {
    const { registry } = createHarness();
    registry.register(state('socket-1'));
    registry.addSubscription('socket-1', 'conv-1');
    registry.addSubscription('socket-1', 'conv-2');

    expect(registry.removeSubscription('socket-1', 'conv-1')).toBe(true);
    expect(registry.removeSubscription('socket-1', 'conv-1')).toBe(false);
    expect(registry.stateFor('socket-1')?.subscriptions).toEqual(
      new Set(['conv-2']),
    );
  });

  it('is a no-op and never throws when no server is attached', async () => {
    const { registry } = createHarness();

    expect(() =>
      registry.emitToConversation('conv-1', 'message:created', {}),
    ).not.toThrow();
    await expect(
      registry.broadcastPresence('user-1', 'ONLINE', new Set()),
    ).resolves.toBeUndefined();
  });

  it('emits to every room a user occupies', async () => {
    const { registry } = createHarness();
    registry.register(state('socket-1', 'user-1', 'public-1'));
    const emit = jestApi.fn();
    const to = jestApi.fn(() => ({ emit }));
    registry.attachServer({ to });

    await registry.broadcastPresence(
      'user-1',
      'AWAY',
      new Set(['conversation:conv-1', 'conversation:conv-2']),
    );

    expect(to).toHaveBeenCalledWith('conversation:conv-1');
    expect(to).toHaveBeenCalledWith('conversation:conv-2');
    expect(emit).toHaveBeenCalledWith('presence:changed', {
      userId: 'public-1',
      status: 'AWAY',
    });
  });

  it('resolves a public id from the socket cache, then the database', async () => {
    const { registry, prisma } = createHarness();
    registry.register(state('socket-1', 'user-1', 'public-1'));

    await expect(registry.resolvePublicId('user-1')).resolves.toBe('public-1');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();

    await expect(registry.resolvePublicId('user-2')).resolves.toBe(
      'public-from-db',
    );
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it('contains a failing emit instead of propagating it', () => {
    const { registry } = createHarness();
    registry.attachServer({
      to: () => {
        throw new Error('adapter down');
      },
    });

    expect(() =>
      registry.emitToUser('user-1', 'conversation:updated', {}),
    ).not.toThrow();
  });
});
