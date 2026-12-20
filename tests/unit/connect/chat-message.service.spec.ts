import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import {
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { ChatAccessService } from '../../../src/modules/connect/chat-access.service';
import { createEventPublisherStub } from '../../support/connect/event-publisher.stub';
import { ChatMessageService } from '../../../src/modules/connect/chat-message.service';
import { CONNECT_ERROR_CODE } from '../../../src/modules/connect/connect.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;
const createdAt = new Date('2026-12-13T09:00:00.000Z');

const viewer: OperixViewer = {
  userId: 'member-a',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-a' },
};

const authorRow = {
  publicId: '33333333-3333-4333-8333-333333333333',
  name: 'Member A',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
};

const conversationPublicId = '11111111-1111-4111-8111-111111111111';
const notificationPublicId = '55555555-5555-4555-8555-555555555555';

function conversation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conv-1',
    publicId: conversationPublicId,
    type: 'DIRECT',
    directUserOneId: 'member-a',
    directUserTwoId: 'member-b',
    directUserOne: { id: 'member-a', status: UserStatus.ACTIVE },
    directUserTwo: { id: 'member-b', status: UserStatus.ACTIVE },
    sequenceCounter: 0n,
    lastMessageAt: null,
    createdAt,
    channel: null,
    ...overrides,
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: 'conv-1',
    publicId: '44444444-4444-4444-8444-444444444444',
    sequence: 1n,
    body: 'Hello',
    clientMessageId: 'client-1',
    createdAt,
    author: authorRow,
    reactions: [],
    ...overrides,
  };
}

function notificationRow(overrides: Record<string, unknown> = {}) {
  return {
    publicId: notificationPublicId,
    type: 'DIRECT_MESSAGE_RECEIVED',
    title: 'New direct message',
    body: 'Member A sent you a direct message.',
    targetType: 'CHAT_CONVERSATION',
    targetPublicId: conversationPublicId,
    readAt: null,
    resolvedAt: null,
    resolution: null,
    createdAt,
    actor: { publicId: authorRow.publicId, name: authorRow.name },
    ...overrides,
  };
}

function createKnownRequestError(code: string) {
  return new Prisma.PrismaClientKnownRequestError('Prisma error', {
    code,
    clientVersion: 'test',
  });
}

function publisherMocks(publisher: unknown): {
  publishMessageCreated: jest.Mock;
  publishNotificationCreated: jest.Mock;
} {
  return publisher as {
    publishMessageCreated: jest.Mock;
    publishNotificationCreated: jest.Mock;
  };
}

function expectAppException(
  error: unknown,
  status: number,
  code: string,
): void {
  const exception = error as {
    getStatus: () => number;
    getResponse: () => unknown;
  };
  expect(exception.getStatus()).toBe(status);
  expect(exception.getResponse()).toMatchObject({ code });
}

async function expectAppRejection(
  operation: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  await expect(operation).rejects.toBeInstanceOf(Error);
  await operation.catch((error: unknown) => {
    expectAppException(error, status, code);
  });
}

function createService(
  tx: Record<string, unknown>,
  prismaOverrides: Record<string, unknown> = {},
) {
  const publisher = createEventPublisherStub();
  const prisma = {
    $transaction: jestApi.fn(
      async (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    ),
    chatMessage: { findUnique: jestApi.fn().mockResolvedValue(null) },
    ...prismaOverrides,
  };
  const service = new ChatMessageService(
    prisma as never,
    new ChatAccessService(),
    publisher,
  );

  return { service, prisma, publisher };
}

describe('ChatMessageService.sendMessage', () => {
  it('allocates the next sequence inside the transaction and returns it as a string', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: {
        findUnique: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(messageRow({ sequence: 9n })),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue(notificationRow()),
      },
      $queryRaw: jestApi.fn().mockResolvedValue([{ sequenceCounter: 9n }]),
    };
    const { service } = createService(tx);

    const result = await service.sendMessage(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      { body: 'Hello', clientMessageId: 'client-1' },
    );

    expect(result.created).toBe(true);
    expect(result.message.sequence).toBe('9');
    expect(Object.keys(result).sort()).toEqual(['created', 'message']);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.chatMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ sequence: 9n }) as object,
      }),
    );
  });

  it('notifies only the other Direct Message participant with a privacy-safe payload', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: {
        findUnique: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(messageRow({ sequence: 9n })),
      },
      notification: {
        create: jestApi.fn().mockResolvedValue(notificationRow()),
      },
      $queryRaw: jestApi.fn().mockResolvedValue([{ sequenceCounter: 9n }]),
    };
    const { service, publisher } = createService(tx);

    await service.sendMessage(viewer, conversationPublicId, {
      body: 'Hello',
      clientMessageId: 'client-1',
    });

    expect(tx.notification.create).toHaveBeenCalledTimes(1);
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: {
        receiverId: 'member-b',
        actorId: 'member-a',
        type: 'DIRECT_MESSAGE_RECEIVED',
        title: 'New direct message',
        body: 'Member A sent you a direct message.',
        targetType: 'CHAT_CONVERSATION',
        targetId: 'conv-1',
        targetPublicId: conversationPublicId,
      },
      select: expect.anything() as object,
    });
    expect(
      publisherMocks(publisher).publishNotificationCreated,
    ).toHaveBeenCalledWith(
      'member-b',
      expect.objectContaining({
        id: notificationPublicId,
        targetId: conversationPublicId,
        actor: { id: authorRow.publicId, name: authorRow.name },
      }),
    );
  });

  it('publishes the message notification only after the transaction resolves', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: {
        findUnique: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(messageRow({ sequence: 9n })),
      },
      notification: {
        create: jestApi.fn().mockRejectedValue(new Error('insert failed')),
      },
      $queryRaw: jestApi.fn().mockResolvedValue([{ sequenceCounter: 9n }]),
    };
    const { service, publisher } = createService(tx);

    await expect(
      service.sendMessage(viewer, conversationPublicId, {
        body: 'Hello',
        clientMessageId: 'client-1',
      }),
    ).rejects.toThrow('insert failed');

    expect(
      publisherMocks(publisher).publishMessageCreated,
    ).not.toHaveBeenCalled();
    expect(
      publisherMocks(publisher).publishNotificationCreated,
    ).not.toHaveBeenCalled();
  });

  it('creates no notification for a channel message', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(
          conversation({
            type: 'CHANNEL',
            directUserOneId: null,
            directUserTwoId: null,
            directUserOne: null,
            directUserTwo: null,
            channel: { visibility: 'ORGANIZATION', teamId: null },
          }),
        ),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: {
        findUnique: jestApi.fn().mockResolvedValue(null),
        create: jestApi.fn().mockResolvedValue(messageRow({ sequence: 4n })),
      },
      notification: {
        create: jestApi.fn(),
      },
      $queryRaw: jestApi.fn().mockResolvedValue([{ sequenceCounter: 4n }]),
    };
    const { service, publisher } = createService(tx);

    await service.sendMessage(viewer, conversationPublicId, {
      body: 'Channel hello',
      clientMessageId: 'client-1',
    });

    expect(tx.notification.create).not.toHaveBeenCalled();
    expect(
      publisherMocks(publisher).publishNotificationCreated,
    ).not.toHaveBeenCalled();
  });

  it('returns the original message for a same-content retry without allocating a sequence', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: {
        findUnique: jestApi.fn().mockResolvedValue(messageRow()),
        create: jestApi.fn(),
      },
      notification: {
        create: jestApi.fn(),
      },
      $queryRaw: jestApi.fn(),
    };
    const { service, publisher } = createService(tx);

    const result = await service.sendMessage(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      { body: 'Hello', clientMessageId: 'client-1' },
    );

    expect(result.created).toBe(false);
    expect(result.message.sequence).toBe('1');
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.chatMessage.create).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
    expect(
      publisherMocks(publisher).publishNotificationCreated,
    ).not.toHaveBeenCalled();
  });

  it('does not notify on a concurrent retry that lost the unique race', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: {
        findUnique: jestApi.fn().mockResolvedValue(null),
        create: jestApi
          .fn()
          .mockRejectedValue(createKnownRequestError('P2002')),
      },
      notification: {
        create: jestApi.fn(),
      },
      $queryRaw: jestApi.fn().mockResolvedValue([{ sequenceCounter: 9n }]),
    };
    const { service, publisher } = createService(tx, {
      chatMessage: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue(messageRow({ sequence: 9n })),
      },
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
    });

    const result = await service.sendMessage(viewer, conversationPublicId, {
      body: 'Hello',
      clientMessageId: 'client-1',
    });

    expect(result.created).toBe(false);
    expect(tx.notification.create).not.toHaveBeenCalled();
    expect(
      publisherMocks(publisher).publishMessageCreated,
    ).not.toHaveBeenCalled();
    expect(
      publisherMocks(publisher).publishNotificationCreated,
    ).not.toHaveBeenCalled();
  });

  it('rejects a clientMessageId reused with different content', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: {
        findUnique: jestApi.fn().mockResolvedValue(messageRow()),
        create: jestApi.fn(),
      },
      $queryRaw: jestApi.fn(),
    };
    const { service } = createService(tx);

    await expectAppRejection(
      service.sendMessage(viewer, '11111111-1111-4111-8111-111111111111', {
        body: 'Different',
        clientMessageId: 'client-1',
      }),
      HttpStatus.CONFLICT,
      CONNECT_ERROR_CODE.MESSAGE_ID_REUSED,
    );

    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('refuses to write into a direct conversation whose counterpart is inactive', async () => {
    const tx = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(
          conversation({
            directUserTwo: { id: 'member-b', status: UserStatus.INACTIVE },
          }),
        ),
      },
      chatParticipant: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
      },
      chatMessage: { findUnique: jestApi.fn(), create: jestApi.fn() },
      $queryRaw: jestApi.fn(),
    };
    const { service } = createService(tx);

    await expectAppRejection(
      service.sendMessage(viewer, '11111111-1111-4111-8111-111111111111', {
        body: 'Hello',
        clientMessageId: 'client-1',
      }),
      HttpStatus.CONFLICT,
      CONNECT_ERROR_CODE.CONVERSATION_READ_ONLY,
    );

    expect(tx.chatMessage.create).not.toHaveBeenCalled();
  });
});

describe('ChatMessageService.listMessages', () => {
  it('rejects before and after used together before touching the database', async () => {
    const prisma = {
      chatConversation: { findUnique: jestApi.fn() },
      chatParticipant: { findUnique: jestApi.fn() },
      chatMessage: { findMany: jestApi.fn() },
    };
    const service = new ChatMessageService(
      prisma as never,
      new ChatAccessService(),
      createEventPublisherStub(),
    );

    await expectAppRejection(
      service.listMessages(viewer, '11111111-1111-4111-8111-111111111111', {
        before: '5',
        after: '1',
        limit: 20,
      }),
      HttpStatus.BAD_REQUEST,
      CONNECT_ERROR_CODE.READ_SEQUENCE_INVALID,
    );

    expect(prisma.chatConversation.findUnique).not.toHaveBeenCalled();
  });

  it('returns the newest page in ascending order with an older cursor', async () => {
    const prisma = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi.fn().mockResolvedValue({ role: 'MEMBER' }),
      },
      chatMessage: {
        findMany: jestApi
          .fn()
          .mockResolvedValue([
            messageRow({ sequence: 3n, publicId: 'm3' }),
            messageRow({ sequence: 2n, publicId: 'm2' }),
            messageRow({ sequence: 1n, publicId: 'm1' }),
          ]),
      },
    };
    const service = new ChatMessageService(
      prisma as never,
      new ChatAccessService(),
      createEventPublisherStub(),
    );

    const result = await service.listMessages(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      { limit: 2 },
    );

    expect(result.data.map((message) => message.sequence)).toEqual(['2', '3']);
    expect(result.meta).toEqual({
      limit: 2,
      hasMore: true,
      nextOlderCursor: '2',
      nextNewerCursor: '3',
    });
  });
});
