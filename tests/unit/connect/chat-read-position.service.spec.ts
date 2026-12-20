import { HttpStatus } from '@nestjs/common';
import {
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { ChatAccessService } from '../../../src/modules/connect/chat-access.service';
import { createEventPublisherStub } from '../../support/connect/event-publisher.stub';
import { ChatReadPositionService } from '../../../src/modules/connect/chat-read-position.service';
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

function conversation(sequenceCounter = 5n) {
  return {
    id: 'conv-1',
    publicId: '11111111-1111-4111-8111-111111111111',
    type: 'DIRECT',
    directUserOneId: 'member-a',
    directUserTwoId: 'member-b',
    directUserOne: { id: 'member-a', status: UserStatus.ACTIVE },
    directUserTwo: { id: 'member-b', status: UserStatus.ACTIVE },
    sequenceCounter,
    lastMessageAt: null,
    createdAt,
    channel: null,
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

function createPrisma(overrides: Record<string, unknown> = {}) {
  return {
    chatConversation: {
      findUnique: jestApi.fn().mockResolvedValue(conversation()),
    },
    chatParticipant: {
      findUnique: jestApi
        .fn()
        .mockResolvedValue({ role: ChatParticipantRole.MEMBER }),
    },
    chatMessage: {
      findUnique: jestApi.fn().mockResolvedValue({ id: 'message-1' }),
    },
    $queryRaw: jestApi.fn(),
    ...overrides,
  };
}

describe('ChatReadPositionService', () => {
  it('rejects a read cursor beyond the committed counter', async () => {
    const prisma = createPrisma();
    const service = new ChatReadPositionService(
      prisma as never,
      new ChatAccessService(),
      createEventPublisherStub(),
    );

    await expectAppRejection(
      service.markRead(viewer, '11111111-1111-4111-8111-111111111111', {
        sequence: '6',
      }),
      HttpStatus.BAD_REQUEST,
      CONNECT_ERROR_CODE.READ_SEQUENCE_INVALID,
    );

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('rejects a cursor that does not reference an existing message', async () => {
    const prisma = createPrisma({
      chatMessage: { findUnique: jestApi.fn().mockResolvedValue(null) },
    });
    const service = new ChatReadPositionService(
      prisma as never,
      new ChatAccessService(),
      createEventPublisherStub(),
    );

    await expectAppRejection(
      service.markRead(viewer, '11111111-1111-4111-8111-111111111111', {
        sequence: '3',
      }),
      HttpStatus.BAD_REQUEST,
      CONNECT_ERROR_CODE.READ_SEQUENCE_INVALID,
    );

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('returns the database position after the atomic GREATEST upsert', async () => {
    const prisma = createPrisma({
      $queryRaw: jestApi
        .fn()
        .mockResolvedValueOnce([
          { lastReadSequence: 4n, lastReadAt: createdAt },
        ])
        .mockResolvedValueOnce([{ conversationId: 'conv-1', unread: 1 }]),
    });
    const service = new ChatReadPositionService(
      prisma as never,
      new ChatAccessService(),
      createEventPublisherStub(),
    );

    const result = await service.markRead(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      { sequence: '3' },
    );

    expect(result.lastReadSequence).toBe('4');
    expect(result.unreadCount).toBe(1);
    expect(result.lastReadAt).toBe(createdAt.toISOString());
  });

  it('accepts sequence zero without validating a message', async () => {
    const prisma = createPrisma({
      $queryRaw: jestApi
        .fn()
        .mockResolvedValueOnce([
          { lastReadSequence: 0n, lastReadAt: createdAt },
        ])
        .mockResolvedValueOnce([]),
    });
    const service = new ChatReadPositionService(
      prisma as never,
      new ChatAccessService(),
      createEventPublisherStub(),
    );

    const result = await service.markRead(
      viewer,
      '11111111-1111-4111-8111-111111111111',
      { sequence: '0' },
    );

    expect(result.lastReadSequence).toBe('0');
    expect(prisma.chatMessage.findUnique).not.toHaveBeenCalled();
  });
});
