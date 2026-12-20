import { HttpStatus } from '@nestjs/common';
import {
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { ChatAccessService } from '../../../src/modules/connect/chat-access.service';
import { ChatReactionService } from '../../../src/modules/connect/chat-reaction.service';
import { CONNECT_ERROR_CODE } from '../../../src/modules/connect/connect.constant';
import { createEventPublisherStub } from '../../support/connect/event-publisher.stub';

const jestApi = import.meta.jest;
const createdAt = new Date('2026-12-14T09:00:00.000Z');
const conversationPublicId = '11111111-1111-4111-8111-111111111111';
const messagePublicId = '44444444-4444-4444-8444-444444444444';

const viewer: OperixViewer = {
  userId: 'member-a',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-a' },
};

function conversation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conv-1',
    publicId: conversationPublicId,
    type: 'DIRECT',
    directUserOneId: 'member-a',
    directUserTwoId: 'member-b',
    directUserOne: { id: 'member-a', status: UserStatus.ACTIVE },
    directUserTwo: { id: 'member-b', status: UserStatus.ACTIVE },
    sequenceCounter: 3n,
    lastMessageAt: createdAt,
    createdAt,
    channel: null,
    ...overrides,
  };
}

function createService(options: {
  participant?: { role: ChatParticipantRole } | null;
  message?: { id: string } | null;
  reactions?: { emoji: string; userId: string }[];
  inserted?: number;
  removed?: number;
}) {
  const prisma = {
    chatConversation: {
      findUnique: jestApi.fn().mockResolvedValue(conversation()),
    },
    chatParticipant: {
      findUnique: jestApi
        .fn()
        .mockResolvedValue(
          options.participant === undefined
            ? { role: ChatParticipantRole.MEMBER }
            : options.participant,
        ),
    },
    chatMessage: {
      findFirst: jestApi
        .fn()
        .mockResolvedValue(
          options.message === undefined ? { id: 'msg-1' } : options.message,
        ),
    },
    chatReaction: {
      createMany: jestApi
        .fn()
        .mockResolvedValue({ count: options.inserted ?? 1 }),
      deleteMany: jestApi
        .fn()
        .mockResolvedValue({ count: options.removed ?? 1 }),
      findMany: jestApi.fn().mockResolvedValue(options.reactions ?? []),
    },
  };
  const publisher = createEventPublisherStub();
  // Read the mock through a plain-object view so the class method signature is
  // not detached from its receiver.
  const publisherMock = publisher as unknown as {
    publishReactionChanged: jest.Mock;
  };

  return {
    service: new ChatReactionService(
      prisma as never,
      new ChatAccessService(),
      publisher,
    ),
    prisma,
    publishReactionChanged: publisherMock.publishReactionChanged,
  };
}

describe('ChatReactionService contract', () => {
  it('adds a reaction with ON CONFLICT semantics and broadcasts once', async () => {
    const { service, prisma, publishReactionChanged } = createService({
      reactions: [
        { emoji: '👍', userId: 'member-a' },
        { emoji: '👍', userId: 'member-b' },
      ],
    });

    const result = await service.addReaction(
      viewer,
      conversationPublicId,
      messagePublicId,
      '👍',
    );

    expect(prisma.chatReaction.createMany).toHaveBeenCalledWith({
      data: [{ messageId: 'msg-1', userId: 'member-a', emoji: '👍' }],
      skipDuplicates: true,
    });
    expect(publishReactionChanged).toHaveBeenCalledTimes(1);
    expect(publishReactionChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationPublicId,
        messageId: messagePublicId,
        actorUserId: 'member-a',
        emoji: '👍',
        action: 'ADDED',
      }),
    );
    expect(result).toEqual({
      messageId: messagePublicId,
      reactions: [{ emoji: '👍', count: 2, reactedByViewer: true }],
    });
  });

  it('treats a duplicate identical add as a no-op and does not rebroadcast', async () => {
    const { service, publishReactionChanged } = createService({
      inserted: 0,
      reactions: [{ emoji: '👍', userId: 'member-a' }],
    });

    const result = await service.addReaction(
      viewer,
      conversationPublicId,
      messagePublicId,
      '👍',
    );

    expect(publishReactionChanged).not.toHaveBeenCalled();
    expect(result.reactions).toEqual([
      { emoji: '👍', count: 1, reactedByViewer: true },
    ]);
  });

  it('broadcasts a removal only when a row was deleted', async () => {
    const { service, publishReactionChanged } = createService({ removed: 1 });

    await service.removeReaction(
      viewer,
      conversationPublicId,
      messagePublicId,
      '👍',
    );

    expect(publishReactionChanged).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'REMOVED', emoji: '👍' }),
    );
  });

  it('is idempotent for a repeated removal', async () => {
    const { service, publishReactionChanged } = createService({ removed: 0 });

    const result = await service.removeReaction(
      viewer,
      conversationPublicId,
      messagePublicId,
      '👍',
    );

    expect(publishReactionChanged).not.toHaveBeenCalled();
    expect(result.messageId).toBe(messagePublicId);
  });

  it('rejects an invalid emoji before touching the database', async () => {
    const { service, prisma } = createService({});

    await expect(
      service.addReaction(
        viewer,
        conversationPublicId,
        messagePublicId,
        'no way',
      ),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.REACTION_INVALID },
    });
    expect(prisma.chatReaction.createMany).not.toHaveBeenCalled();
  });

  it('cannot react to a message id from another conversation', async () => {
    const { service, prisma } = createService({ message: null });

    await expect(
      service.addReaction(viewer, conversationPublicId, messagePublicId, '👍'),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.MESSAGE_NOT_FOUND },
    });
    expect(prisma.chatMessage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          publicId: messagePublicId,
          conversationId: 'conv-1',
        },
      }),
    );
    expect(prisma.chatReaction.createMany).not.toHaveBeenCalled();
  });

  it('denies reaction when the viewer is not a participant', async () => {
    const { service, prisma } = createService({ participant: null });

    await expect(
      service.addReaction(viewer, conversationPublicId, messagePublicId, '👍'),
    ).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND },
      status: HttpStatus.NOT_FOUND,
    });
    expect(prisma.chatReaction.createMany).not.toHaveBeenCalled();
  });

  it('marks reactedByViewer only for the caller', async () => {
    const { service } = createService({
      reactions: [{ emoji: '🎉', userId: 'member-b' }],
    });

    const result = await service.addReaction(
      viewer,
      conversationPublicId,
      messagePublicId,
      '🎉',
    );

    expect(result.reactions).toEqual([
      { emoji: '🎉', count: 1, reactedByViewer: false },
    ]);
  });
});
