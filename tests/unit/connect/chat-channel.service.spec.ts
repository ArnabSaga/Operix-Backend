import { HttpStatus } from '@nestjs/common';

import {
  ChatChannelVisibility,
  ChatConversationType,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { ChatAccessService } from '../../../src/modules/connect/chat-access.service';
import { ChatChannelService } from '../../../src/modules/connect/chat-channel.service';
import { CONNECT_ERROR_CODE } from '../../../src/modules/connect/connect.constant';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { createEventPublisherStub } from '../../support/connect/event-publisher.stub';
import { createSubscriptionStub } from '../../support/connect/subscription.stub';

const jestApi = import.meta.jest;

const conversationCreatedAt = new Date('2026-12-14T09:00:00.000Z');
const conversationPublicId = '11111111-1111-4111-8111-111111111111';

const superAdminViewer: OperixViewer = {
  userId: 'super-admin',
  role: UserRole.SUPER_ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'GLOBAL' },
};

const teamAdminViewer: OperixViewer = {
  userId: 'team-admin',
  role: UserRole.ADMIN,
  status: UserStatus.ACTIVE,
  scope: { type: 'ADMIN', teamIds: ['team-1'] },
};

function channelRow(ownerId: string) {
  return {
    id: 'channel-1',
    conversationId: 'conv-1',
    name: 'Ops',
    description: null,
    visibility: ChatChannelVisibility.TEAM,
    teamId: 'team-1',
    ownerId,
    createdAt: conversationCreatedAt,
    updatedAt: conversationCreatedAt,
    team: { publicId: 'team-public', name: 'Team One' },
    owner: {
      publicId: ownerId,
      name: 'Owner',
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    },
    conversation: {
      publicId: conversationPublicId,
      sequenceCounter: 0n,
      lastMessageAt: null,
      createdAt: conversationCreatedAt,
    },
  };
}

function participantRow(userId: string) {
  return {
    userId,
    role: ChatParticipantRole.ADMIN,
    joinedAt: conversationCreatedAt,
    user: {
      publicId: userId,
      name: 'Owner',
      role: UserRole.ADMIN,
      status: UserStatus.ACTIVE,
    },
  };
}

function createService(options: {
  ownerId: string;
  teamAdminStatus: UserStatus;
  failParticipantCreate?: boolean;
}) {
  const tx = {
    chatConversation: {
      create: jestApi.fn().mockResolvedValue({
        id: 'conv-1',
        publicId: conversationPublicId,
        createdAt: conversationCreatedAt,
      }),
    },
    chatChannel: {
      create: jestApi.fn().mockResolvedValue({}),
      findUniqueOrThrow: jestApi
        .fn()
        .mockResolvedValue(channelRow(options.ownerId)),
    },
    chatParticipant: {
      create: options.failParticipantCreate
        ? jestApi.fn().mockRejectedValue(new Error('participant insert failed'))
        : jestApi.fn().mockResolvedValue({}),
      findMany: jestApi
        .fn()
        .mockResolvedValue([participantRow(options.ownerId)]),
    },
    chatReadPosition: {
      create: jestApi.fn().mockResolvedValue({}),
    },
  };
  const transaction = jestApi.fn(
    async (callback: (client: unknown) => Promise<unknown>) => callback(tx),
  );
  const prisma = {
    $transaction: transaction,
    team: {
      findUnique: jestApi.fn().mockResolvedValue({
        id: 'team-1',
        publicId: 'team-public',
        name: 'Team One',
        adminId: 'team-admin',
        admin: { status: options.teamAdminStatus },
      }),
    },
  };
  const publisher = createEventPublisherStub();
  const service = new ChatChannelService(
    prisma as never,
    new ChatAccessService(),
    publisher,
    createSubscriptionStub(),
  );

  return {
    service,
    tx,
    transaction,
    publisher,
    prisma,
    publishAccess: publisherMocks(publisher).publishConversationAccess,
  };
}

function publisherMocks(publisher: unknown): {
  publishConversationAccess: jest.Mock;
} {
  return publisher as { publishConversationAccess: jest.Mock };
}

function teamChannelDto() {
  return {
    name: 'Ops',
    visibility: ChatChannelVisibility.TEAM,
    teamId: 'team-public',
  };
}

describe('ChatChannelService.createChannel', () => {
  it('assigns a Super Admin-created TEAM channel to the Team Admin', async () => {
    const { service, tx, publishAccess } = createService({
      ownerId: 'team-admin',
      teamAdminStatus: UserStatus.ACTIVE,
    });

    const result = await service.createChannel(
      superAdminViewer,
      teamChannelDto(),
    );

    expect(result.owner.id).toBe('team-admin');
    expect(result.viewerRole).toBeNull();
    expect(tx.chatChannel.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ ownerId: 'team-admin' }) as object,
    });
    expect(tx.chatParticipant.create).toHaveBeenCalledTimes(1);
    expect(tx.chatParticipant.create).toHaveBeenCalledWith({
      data: {
        conversationId: 'conv-1',
        userId: 'team-admin',
        role: ChatParticipantRole.ADMIN,
      },
    });
    expect(tx.chatParticipant.create).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: 'super-admin' }) as object,
      }),
    );
    expect(publishAccess).toHaveBeenCalledWith(
      'team-admin',
      conversationPublicId,
      true,
    );
  });

  it('keeps an ADMIN creator as the owner', async () => {
    const { service, tx } = createService({
      ownerId: 'team-admin',
      teamAdminStatus: UserStatus.ACTIVE,
    });

    const result = await service.createChannel(
      teamAdminViewer,
      teamChannelDto(),
    );

    expect(result.owner.id).toBe('team-admin');
    expect(result.viewerRole).toBe(ChatParticipantRole.ADMIN);
    expect(tx.chatChannel.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ ownerId: 'team-admin' }) as object,
    });
  });

  it('refuses creation without an active Team Admin before any write', async () => {
    const { service, transaction } = createService({
      ownerId: 'team-admin',
      teamAdminStatus: UserStatus.SUSPENDED,
    });

    const operation = service.createChannel(superAdminViewer, teamChannelDto());

    await expect(operation).rejects.toMatchObject({
      response: { code: CONNECT_ERROR_CODE.CHANNEL_TEAM_ADMIN_UNAVAILABLE },
    });
    await operation.catch((error: { getStatus: () => number }) => {
      expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
    });

    expect(transaction).not.toHaveBeenCalled();
  });

  it('does not publish access when the creation transaction fails', async () => {
    const { service, publishAccess } = createService({
      ownerId: 'team-admin',
      teamAdminStatus: UserStatus.ACTIVE,
      failParticipantCreate: true,
    });

    await expect(
      service.createChannel(superAdminViewer, teamChannelDto()),
    ).rejects.toThrow('participant insert failed');

    expect(publishAccess).not.toHaveBeenCalled();
  });

  it('keeps the conversation type and public UUID contract', async () => {
    const { service, tx } = createService({
      ownerId: 'team-admin',
      teamAdminStatus: UserStatus.ACTIVE,
    });

    const result = await service.createChannel(
      superAdminViewer,
      teamChannelDto(),
    );

    expect(tx.chatConversation.create).toHaveBeenCalledWith({
      data: { type: ChatConversationType.CHANNEL },
      select: { id: true, publicId: true, createdAt: true },
    });
    expect(result.id).toBe(conversationPublicId);
    expect(result.sequenceCounter).toBe('0');
    expect(result.lastReadSequence).toBe('0');
    expect(result.createdAt).toBe(conversationCreatedAt.toISOString());
  });
});
