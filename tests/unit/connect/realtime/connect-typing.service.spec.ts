import { ConnectTypingService } from '../../../../src/modules/connect/realtime/connect-typing.service';
import { createConnectRealtimeOptions } from '../../../../src/modules/connect/realtime/connect-realtime.options';

const conversationId = '11111111-1111-4111-8111-111111111111';

function createService(ttlMs = 1_000) {
  return new ConnectTypingService(
    createConnectRealtimeOptions({ typingTtlMs: ttlMs }),
  );
}

describe('ConnectTypingService', () => {
  it('announces typing once for the first tab and keeps it while a second tab types', () => {
    const service = createService();

    expect(service.start(conversationId, 'user-1', 'socket-1', 0)).toBe(true);
    expect(service.start(conversationId, 'user-1', 'socket-2', 0)).toBe(false);
    expect(service.start(conversationId, 'user-2', 'socket-3', 0)).toBe(true);
    expect(service.isTyping(conversationId, 'user-1', 1)).toBe(true);
  });

  it('stops only when the last tab stops', () => {
    const service = createService();

    service.start(conversationId, 'user-1', 'socket-1', 0);
    service.start(conversationId, 'user-1', 'socket-2', 0);

    expect(service.stop(conversationId, 'user-1', 'socket-1', 10)).toBe(false);
    expect(service.isTyping(conversationId, 'user-1', 10)).toBe(true);
    expect(service.stop(conversationId, 'user-1', 'socket-2', 10)).toBe(true);
    expect(service.isTyping(conversationId, 'user-1', 10)).toBe(false);
  });

  it('expires an indicator after the configured TTL', () => {
    const service = createService(1_000);

    service.start(conversationId, 'user-1', 'socket-1', 0);

    expect(service.sweep(999)).toEqual([]);
    expect(service.sweep(1_000)).toEqual([
      { conversationId, userId: 'user-1' },
    ]);
    expect(service.isTyping(conversationId, 'user-1', 1_001)).toBe(false);
  });

  it('clears typing for a socket that disconnects', () => {
    const service = createService();

    service.start(conversationId, 'user-1', 'socket-1', 0);
    service.start(conversationId, 'user-1', 'socket-2', 0);

    expect(service.removeSocket('socket-1', 0)).toEqual([]);
    expect(service.removeSocket('socket-2', 0)).toEqual([
      { conversationId, userId: 'user-1' },
    ]);
  });

  it('clears a user across every conversation when access is revoked', () => {
    const other = '22222222-2222-4222-8222-222222222222';
    const service = createService();

    service.start(conversationId, 'user-1', 'socket-1', 0);
    service.start(other, 'user-1', 'socket-1', 0);

    expect(service.stopAll(conversationId, 'user-1')).toBe(true);
    expect(service.stopAll(conversationId, 'user-1')).toBe(false);
    expect(service.isTyping(conversationId, 'user-1', 1)).toBe(false);
    expect(service.isTyping(other, 'user-1', 1)).toBe(true);
  });

  it('ignores a stop for an unknown socket', () => {
    const service = createService();

    expect(service.stop(conversationId, 'user-1', 'socket-x', 0)).toBe(false);
  });
});
