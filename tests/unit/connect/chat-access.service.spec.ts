import { HttpStatus } from '@nestjs/common';
import {
  ChatChannelVisibility,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import {
  ChatAccessService,
  conversationNotFound,
} from '../../../src/modules/connect/chat-access.service';
import { CONNECT_ERROR_CODE } from '../../../src/modules/connect/connect.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';

const jestApi = import.meta.jest;
const createdAt = new Date('2026-12-13T09:00:00.000Z');

function createViewer(overrides: Partial<OperixViewer> = {}): OperixViewer {
  return {
    userId: 'member-a',
    role: UserRole.MEMBER,
    status: UserStatus.ACTIVE,
    scope: { type: 'MEMBER', teamId: 'team-a' },
    ...overrides,
  };
}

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

describe('ChatAccessService', () => {
  const service = new ChatAccessService();

  it('returns the participant role for a readable direct conversation', async () => {
    const db = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: {
        findUnique: jestApi.fn().mockResolvedValue({
          role: ChatParticipantRole.MEMBER,
        }),
      },
    };

    const result = await service.loadReadableConversation(
      db as never,
      createViewer(),
      '11111111-1111-4111-8111-111111111111',
    );

    expect(result.participantRole).toBe(ChatParticipantRole.MEMBER);
    expect(result.id).toBe('conv-1');
  });

  it('hides a missing conversation behind a 404', async () => {
    const db = {
      chatConversation: { findUnique: jestApi.fn().mockResolvedValue(null) },
      chatParticipant: { findUnique: jestApi.fn() },
    };

    await expectAppRejection(
      service.loadReadableConversation(
        db as never,
        createViewer(),
        '11111111-1111-4111-8111-111111111111',
      ),
      HttpStatus.NOT_FOUND,
      CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
    );
  });

  it('hides a conversation from a non-participant behind the same 404', async () => {
    const db = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(conversation()),
      },
      chatParticipant: { findUnique: jestApi.fn().mockResolvedValue(null) },
    };

    await expectAppRejection(
      service.loadReadableConversation(
        db as never,
        createViewer(),
        '11111111-1111-4111-8111-111111111111',
      ),
      HttpStatus.NOT_FOUND,
      CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
    );

    expect(conversationNotFound().getStatus()).toBe(HttpStatus.NOT_FOUND);
  });

  it('revokes a Team channel when live Team membership is gone', async () => {
    const teamChannel = conversation({
      type: 'CHANNEL',
      directUserOneId: null,
      directUserTwoId: null,
      directUserOne: null,
      directUserTwo: null,
      channel: {
        id: 'channel-1',
        conversationId: 'conv-1',
        name: 'Team channel',
        description: null,
        visibility: ChatChannelVisibility.TEAM,
        teamId: 'team-b',
        ownerId: 'member-a',
        createdAt,
        updatedAt: createdAt,
        team: {
          publicId: '22222222-2222-4222-8222-222222222222',
          name: 'Team B',
        },
        owner: {
          publicId: '33333333-3333-4333-8333-333333333333',
          name: 'Owner',
          role: UserRole.MEMBER,
          status: UserStatus.ACTIVE,
        },
      },
    });

    const db = {
      chatConversation: {
        findUnique: jestApi.fn().mockResolvedValue(teamChannel),
      },
      chatParticipant: {
        findUnique: jestApi.fn().mockResolvedValue({
          role: ChatParticipantRole.MEMBER,
        }),
      },
      team: { findFirst: jestApi.fn().mockResolvedValue(null) },
    };

    await expectAppRejection(
      service.loadReadableConversation(
        db as never,
        createViewer(),
        '11111111-1111-4111-8111-111111111111',
      ),
      HttpStatus.NOT_FOUND,
      CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
    );
  });

  it('marks a direct conversation read-only when the counterpart is inactive', () => {
    const result = service.assertConversationAcceptsMessages.bind(service);

    expect(() =>
      result(
        conversation({
          directUserTwo: { id: 'member-b', status: UserStatus.SUSPENDED },
        }) as never,
        'member-a',
      ),
    ).toThrow(/not active/);
  });

  it('rejects channel administration by a plain Member', () => {
    expect(() =>
      service.assertChannelAdmin(
        'member-a',
        {
          visibility: ChatChannelVisibility.PRIVATE,
          teamId: null,
          ownerId: 'owner',
        },
        ChatParticipantRole.MEMBER,
      ),
    ).toThrow(/channel owner or a channel administrator/);
  });
});
