import { ConnectRateLimiter } from '../../../../src/modules/connect/realtime/connect-rate-limiter.service';

describe('ConnectRateLimiter', () => {
  it('allows the configured number of events and then rejects for the window', () => {
    const limiter = new ConnectRateLimiter();

    expect(limiter.consume('message:user-1', 2, 1_000, 0).allowed).toBe(true);
    expect(limiter.consume('message:user-1', 2, 1_000, 100).allowed).toBe(true);

    const blocked = limiter.consume('message:user-1', 2, 1_000, 200);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfter).toBe(1);
  });

  it('resets the budget in the next window', () => {
    const limiter = new ConnectRateLimiter();

    limiter.consume('typing:user-1', 1, 1_000, 0);
    expect(limiter.consume('typing:user-1', 1, 1_000, 500).allowed).toBe(false);
    expect(limiter.consume('typing:user-1', 1, 1_000, 1_000).allowed).toBe(
      true,
    );
  });

  it('budgets each key independently', () => {
    const limiter = new ConnectRateLimiter();

    expect(limiter.consume('message:user-1', 1, 1_000, 0).allowed).toBe(true);
    expect(limiter.consume('message:user-2', 1, 1_000, 0).allowed).toBe(true);
  });

  it('prunes stale windows', () => {
    const limiter = new ConnectRateLimiter();

    limiter.consume('message:user-1', 1, 1_000, 0);
    limiter.consume('message:user-2', 1, 1_000, 2_000);

    limiter.prune(1_000, 2_000);

    // Only the still-current window survives; the stale key starts fresh.
    expect(limiter.consume('message:user-1', 1, 1_000, 2_000).allowed).toBe(
      true,
    );
  });
});
