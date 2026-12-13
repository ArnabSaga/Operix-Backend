import type { ConnectSubscriptionService } from '../../../src/modules/connect/realtime/connect-subscription.service';

const jestApi = import.meta.jest;

/**
 * No-op revocation/subscription stub for isolated service suites.
 *
 * Tests that assert revocation behaviour use the real service; suites that only
 * exercise an unrelated mutation use this stub so the added constructor
 * dependency stays explicit and inert.
 */
export function createSubscriptionStub(): ConnectSubscriptionService & {
  revokeUser: jest.Mock;
  revokeTeamChannels: jest.Mock;
  evictFromConversation: jest.Mock;
} {
  return {
    subscribe: jestApi.fn(() =>
      Promise.resolve({ conversationId: '', sequenceCounter: '0' }),
    ),
    unsubscribe: jestApi.fn(() => false),
    isSubscribed: jestApi.fn(() => false),
    evictFromConversation: jestApi.fn(() => Promise.resolve()),
    revokeTeamChannels: jestApi.fn(() => Promise.resolve<string[]>([])),
    revokeUser: jestApi.fn(() => Promise.resolve(0)),
  } as unknown as ConnectSubscriptionService & {
    revokeUser: jest.Mock;
    revokeTeamChannels: jest.Mock;
    evictFromConversation: jest.Mock;
  };
}
