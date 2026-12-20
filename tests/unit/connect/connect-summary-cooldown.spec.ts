import { CONNECT_ERROR_CODE } from '../../../src/modules/connect/connect.constant';
import {
  CONNECT_SUMMARY_COOLDOWN_MAX_ENTRIES,
  CONNECT_SUMMARY_COOLDOWN_MS,
} from '../../../src/modules/connect/connect-summary.constant';
import { ConnectSummaryCooldown } from '../../../src/modules/connect/connect-summary-cooldown';

function expectCooldown(promise: () => void, retryAfter: number): void {
  let caught: unknown;

  try {
    promise();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeDefined();

  const exception = caught as {
    getStatus: () => number;
    getResponse: () => unknown;
  };

  expect(exception.getStatus()).toBe(429);
  expect(exception.getResponse()).toMatchObject({
    code: CONNECT_ERROR_CODE.SUMMARY_COOLDOWN,
    details: { retryAfter },
  });
}

describe('ConnectSummaryCooldown', () => {
  it('allows the first request and rejects a second inside the window', () => {
    const cooldown = new ConnectSummaryCooldown();

    cooldown.assertAllowed('member-a', 'conv-public', 1_000);

    expectCooldown(
      () => cooldown.assertAllowed('member-a', 'conv-public', 1_500),
      30,
    );
  });

  it('allows the request again once the cooldown has elapsed', () => {
    const cooldown = new ConnectSummaryCooldown();

    cooldown.assertAllowed('member-a', 'conv-public', 1_000);
    cooldown.assertAllowed(
      'member-a',
      'conv-public',
      1_000 + CONNECT_SUMMARY_COOLDOWN_MS,
    );
  });

  it('budgets each viewer and conversation independently', () => {
    const cooldown = new ConnectSummaryCooldown();

    cooldown.assertAllowed('member-a', 'conv-1', 1_000);

    cooldown.assertAllowed('member-b', 'conv-1', 1_000);
    cooldown.assertAllowed('member-a', 'conv-2', 1_000);
  });

  it('does not let one participant block another on the same conversation', () => {
    const cooldown = new ConnectSummaryCooldown();

    cooldown.assertAllowed('member-a', 'conv-1', 1_000);

    expect(() =>
      cooldown.assertAllowed('member-b', 'conv-1', 1_000),
    ).not.toThrow();
  });

  it('reset clears every entry', () => {
    const cooldown = new ConnectSummaryCooldown();

    cooldown.assertAllowed('member-a', 'conv-1', 1_000);
    cooldown.reset();
    cooldown.assertAllowed('member-a', 'conv-1', 1_000);
  });

  it('enforces a hard entry ceiling when no entry has expired', () => {
    const cooldown = new ConnectSummaryCooldown();
    const now = 1_000;

    for (
      let index = 0;
      index < CONNECT_SUMMARY_COOLDOWN_MAX_ENTRIES;
      index += 1
    ) {
      cooldown.assertAllowed(`user-${index}`, 'conv-1', now);
    }

    // The map is full of fresh entries, so the oldest key is dropped to keep
    // the in-process structure bounded.
    cooldown.assertAllowed('fresh-user', 'conv-1', now);

    expect(() => cooldown.assertAllowed('user-0', 'conv-1', now)).not.toThrow();
  });

  it('prunes expired entries when the map exceeds its ceiling', () => {
    const cooldown = new ConnectSummaryCooldown();
    const now = CONNECT_SUMMARY_COOLDOWN_MS + 1;

    for (
      let index = 0;
      index < CONNECT_SUMMARY_COOLDOWN_MAX_ENTRIES;
      index += 1
    ) {
      cooldown.assertAllowed(`user-${index}`, 'conv-1', 0);
    }

    // The new key pushes the map over the ceiling; every earlier entry is
    // expired at `now`, so they are removed rather than growing forever.
    cooldown.assertAllowed('fresh-user', 'conv-1', now);
    cooldown.assertAllowed('fresh-user-2', 'conv-1', now);

    expect(() => cooldown.assertAllowed('user-0', 'conv-1', now)).not.toThrow();
  });
});
