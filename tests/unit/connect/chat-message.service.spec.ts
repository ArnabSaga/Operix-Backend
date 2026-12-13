import { HttpStatus } from '@nestjs/common';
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

function conversation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conv-1',
    publicId: '11111111-1111-4111-8111-111111111111',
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

function createService(tx: Record<string, unknown>) {
  const prisma = {
    $transaction: jestApi.fn(
      async (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    ),
    chatMessage: { findUnique: jestApi.fn().mockResolvedValue(null) },
  };
  const service = new ChatMessageService(
    prisma as never,
    new ChatAccessService(),
    createEventPublisherStub(),
  );

  return { service, prisma };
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
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.chatMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ sequence: 9n }) as object,
      }),
    );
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
      $queryRaw: jestApi.fn(),
    };
    const { service } = createService(tx);

    const result = await service.sendMessage(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      { body: 'Hello', clientMessageId: 'client-1' },
    );

    expect(result.created).toBe(false);
    expect(result.message.sequence).toBe('1');
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.chatMessage.create).not.toHaveBeenCalled();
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
