import { ConnectMaintenanceService } from '../../../../src/modules/connect/realtime/connect-maintenance.service';
import { createConnectRealtimeOptions } from '../../../../src/modules/connect/realtime/connect-realtime.options';

const jestApi = import.meta.jest;

function createHarness() {
  const state = {
    socket: { id: 'socket-1' },
    userId: 'user-1',
    publicId: 'public-1',
    headers: { cookie: 'session=1' },
    subscriptions: new Set<string>(),
  };
  const registry = {
    userIds: jestApi.fn(() => ['user-1']),
    socketsForUser: jestApi.fn<() => unknown[]>(() => [state]),
    resolvePublicId: jestApi.fn(() => Promise.resolve('public-1')),
    emitToConversation: jestApi.fn(),
  };
  const presence = { sweep: jestApi.fn(() => Promise.resolve()) };
  const typing = { sweep: jestApi.fn<() => unknown[]>(() => []) };
  const wsAuth = {
    revalidate: jestApi.fn<() => Promise<unknown>>(() =>
      Promise.resolve({ userId: 'user-1' }),
    ),
  };
  const subscriptions = { revokeUser: jestApi.fn(() => Promise.resolve(1)) };
  const limiter = { prune: jestApi.fn() };

  const service = new ConnectMaintenanceService(
    registry as never,
    presence as never,
    typing as never,
    wsAuth as never,
    subscriptions as never,
    limiter as never,
    createConnectRealtimeOptions({ sessionRevalidationIntervalMs: 60_000 }),
  );

  return {
    service,
    registry,
    presence,
    typing,
    wsAuth,
    subscriptions,
    limiter,
  };
}

describe('ConnectMaintenanceService', () => {
  it('keeps a connection whose session and account are still valid', async () => {
    const { service, subscriptions } = createHarness();

    await expect(service.revalidateSessions()).resolves.toEqual([]);
    expect(subscriptions.revokeUser).not.toHaveBeenCalled();
  });

  it('revokes a connection whose session expired', async () => {
    const { service, wsAuth, subscriptions } = createHarness();
    wsAuth.revalidate.mockResolvedValue(null);

    await expect(service.revalidateSessions()).resolves.toEqual(['user-1']);
    expect(subscriptions.revokeUser).toHaveBeenCalledWith('user-1');
  });

  it('does not disconnect everyone when revalidation hits a transient error', async () => {
    const { service, wsAuth, subscriptions } = createHarness();
    wsAuth.revalidate.mockRejectedValue(new Error('db down'));

    await expect(service.revalidateSessions()).resolves.toEqual([]);
    expect(subscriptions.revokeUser).not.toHaveBeenCalled();
  });

  it('sweeps presence, typing and rate-limit windows each cycle', async () => {
    const { service, presence, typing, limiter, registry } = createHarness();
    typing.sweep.mockReturnValue([
      {
        conversationId: '11111111-1111-4111-8111-111111111111',
        userId: 'user-1',
      },
    ]);

    await service.runMaintenance(10_000);

    expect(presence.sweep).toHaveBeenCalledWith(10_000);
    expect(typing.sweep).toHaveBeenCalledWith(10_000);
    expect(limiter.prune).toHaveBeenCalled();
    expect(registry.emitToConversation).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      'typing:changed',
      expect.objectContaining({ userId: 'public-1', typing: false }),
    );
  });

  it('runs session revalidation at most once per configured interval', async () => {
    const { service, wsAuth } = createHarness();

    await service.runMaintenance(0);
    await service.runMaintenance(30_000);
    expect(wsAuth.revalidate).toHaveBeenCalledTimes(1);

    await service.runMaintenance(60_001);
    expect(wsAuth.revalidate).toHaveBeenCalledTimes(2);
  });
});
