import { ChatPresenceVisibility } from '../../../../generated/prisma/enums';
import { ConnectPresenceService } from '../../../../src/modules/connect/realtime/connect-presence.service';
import { createConnectRealtimeOptions } from '../../../../src/modules/connect/realtime/connect-realtime.options';

const jestApi = import.meta.jest;

function createHarness(
  overrides: {
    awayAfterMs?: number;
    offlineGraceMs?: number;
    visibility?: string;
  } = {},
) {
  const registry = {
    broadcastPresence: jestApi.fn(() => Promise.resolve()),
    roomsOfUser: jestApi.fn(() => new Set(['conversation:conv-1'])),
    forgetUserRooms: jestApi.fn(),
  };
  const prisma = {
    chatPresence: {
      findUnique: jestApi.fn(() =>
        Promise.resolve({
          visibility: overrides.visibility ?? ChatPresenceVisibility.EVERYONE,
        }),
      ),
      upsert: jestApi.fn(() => Promise.resolve({ userId: 'user-1' })),
    },
  };
  const options = createConnectRealtimeOptions({
    presenceAwayAfterMs: overrides.awayAfterMs ?? 1_000,
    presenceOfflineGraceMs: overrides.offlineGraceMs ?? 500,
  });
  const service = new ConnectPresenceService(
    registry as never,
    prisma as never,
    options,
  );

  return { service, registry, prisma };
}

describe('ConnectPresenceService', () => {
  it('reports ONLINE on the first authenticated connection', async () => {
    const { service, registry } = createHarness();

    await expect(
      service.onConnected('user-1', 'socket-1', 1_000),
    ).resolves.toBe('ONLINE');
    expect(service.statusOf('user-1')).toBe('ONLINE');
    expect(registry.broadcastPresence).toHaveBeenLastCalledWith(
      'user-1',
      'ONLINE',
      expect.any(Set),
    );
  });

  it('keeps the user ONLINE when one of several tabs closes', async () => {
    const { service } = createHarness();

    await service.onConnected('user-1', 'socket-1', 1_000);
    await service.onConnected('user-1', 'socket-2', 1_000);
    await service.onDisconnected('user-1', 'socket-1', 1_100);

    expect(service.statusOf('user-1')).toBe('ONLINE');
    expect(service.connectionCount('user-1')).toBe(1);
  });

  it('does not treat one disconnected device as offline while another is idle', async () => {
    const { service } = createHarness({ awayAfterMs: 1_000 });

    await service.onConnected('user-1', 'socket-1', 0);
    await service.onConnected('user-1', 'socket-2', 0);
    await service.onDisconnected('user-1', 'socket-1', 1_500);
    await service.sweep(1_500);

    // The remaining device is idle past the threshold, so the user is AWAY —
    // never OFFLINE while a connection still exists.
    expect(service.statusOf('user-1')).toBe('AWAY');
  });

  it('demotes an idle user to AWAY and returns to ONLINE on activity', async () => {
    const { service, registry } = createHarness({ awayAfterMs: 1_000 });

    await service.onConnected('user-1', 'socket-1', 0);
    await service.sweep(999);
    expect(service.statusOf('user-1')).toBe('ONLINE');

    await service.sweep(1_001);
    expect(service.statusOf('user-1')).toBe('AWAY');
    expect(registry.broadcastPresence).toHaveBeenLastCalledWith(
      'user-1',
      'AWAY',
      expect.any(Set),
    );

    await expect(service.onActivity('user-1', 'socket-1', 1_002)).resolves.toBe(
      'ONLINE',
    );
  });

  it('stays online when any one tab is active', async () => {
    const { service } = createHarness({ awayAfterMs: 1_000 });

    await service.onConnected('user-1', 'socket-1', 0);
    await service.onConnected('user-1', 'socket-2', 0);
    await service.onActivity('user-1', 'socket-2', 900);
    await service.sweep(1_100);

    expect(service.statusOf('user-1')).toBe('ONLINE');
  });

  it('goes OFFLINE only after the grace period and persists lastSeenAt once', async () => {
    const { service, prisma, registry } = createHarness({
      offlineGraceMs: 500,
    });

    await service.onConnected('user-1', 'socket-1', 0);
    await service.onDisconnected('user-1', 'socket-1', 1_000);

    await service.sweep(1_400);
    expect(service.statusOf('user-1')).toBe('ONLINE');
    expect(prisma.chatPresence.upsert).not.toHaveBeenCalled();

    await service.sweep(1_500);
    expect(service.statusOf('user-1')).toBe('OFFLINE');
    expect(prisma.chatPresence.upsert).toHaveBeenCalledTimes(1);
    expect(registry.broadcastPresence).toHaveBeenLastCalledWith(
      'user-1',
      'OFFLINE',
      expect.any(Set),
    );
    expect(registry.forgetUserRooms).toHaveBeenCalledWith('user-1');
  });

  it('cancels a pending OFFLINE when the user reconnects inside the grace window', async () => {
    const { service, prisma } = createHarness({ offlineGraceMs: 500 });

    await service.onConnected('user-1', 'socket-1', 0);
    await service.onDisconnected('user-1', 'socket-1', 1_000);
    await service.onConnected('user-1', 'socket-2', 1_200);
    await service.sweep(1_600);

    expect(service.statusOf('user-1')).toBe('ONLINE');
    expect(prisma.chatPresence.upsert).not.toHaveBeenCalled();
  });

  it('never writes lastSeenAt on a heartbeat', async () => {
    const { service, prisma } = createHarness({ awayAfterMs: 1_000 });

    await service.onConnected('user-1', 'socket-1', 0);
    await service.onActivity('user-1', 'socket-1', 500);
    await service.onActivity('user-1', 'socket-1', 900);
    await service.sweep(950);

    expect(prisma.chatPresence.upsert).not.toHaveBeenCalled();
  });

  it('does not broadcast a presence transition when visibility is NOBODY', async () => {
    const { service, registry } = createHarness({
      awayAfterMs: 1_000,
      visibility: ChatPresenceVisibility.NOBODY,
    });

    await service.onConnected('user-1', 'socket-1', 0);
    await service.sweep(1_001);

    expect(service.statusOf('user-1')).toBe('AWAY');
    expect(registry.broadcastPresence).not.toHaveBeenCalled();
  });
});
