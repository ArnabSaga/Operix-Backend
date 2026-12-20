import type { ConnectEventPublisher } from '../../../src/modules/connect/realtime/connect-event.publisher';

const jestApi = import.meta.jest;

/**
 * No-op publisher for suites that exercise a service in isolation.
 *
 * The real publisher only emits to a Socket.IO server that a unit test never
 * attaches, so this stub keeps the constructor contract explicit without
 * pulling the realtime layer into unrelated assertions.
 */
export function createEventPublisherStub(): ConnectEventPublisher & {
  publishMessageCreated: jest.Mock;
  publishReadUpdated: jest.Mock;
  publishReactionChanged: jest.Mock;
  publishConversationAccess: jest.Mock;
  publishConversationDescriptor: jest.Mock;
  publishNotificationCreated: jest.Mock;
} {
  return {
    publishMessageCreated: jestApi.fn(() => Promise.resolve()),
    publishReadUpdated: jestApi.fn(() => Promise.resolve()),
    publishReactionChanged: jestApi.fn(() => Promise.resolve()),
    publishConversationAccess: jestApi.fn(() => Promise.resolve()),
    publishConversationDescriptor: jestApi.fn(() => undefined),
    publishNotificationCreated: jestApi.fn(() => Promise.resolve()),
  } as unknown as ConnectEventPublisher & {
    publishMessageCreated: jest.Mock;
    publishReadUpdated: jest.Mock;
    publishReactionChanged: jest.Mock;
    publishConversationAccess: jest.Mock;
    publishConversationDescriptor: jest.Mock;
    publishNotificationCreated: jest.Mock;
  };
}
