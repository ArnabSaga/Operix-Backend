import {
  AssistantAnswerStatus,
  AssistantMessageRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import { AssistantConversationService } from '../../../src/modules/assistant/assistant-conversation.service';
import type { AssistantService } from '../../../src/modules/assistant/assistant.service';
import type { AiService } from '../../../src/shared/ai/ai.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import type { PrismaService } from '../../../src/database/prisma.service';

const jestApi = import.meta.jest;

const conversationId = '0f9c1b0e-3c57-4c62-9f6b-2c6f6a3d5e11';
const messageId = '2f9c1b0e-3c57-4c62-9f6b-2c6f6a3d5e11';
const createdAt = new Date('2026-12-18T08:00:00.000Z');
const updatedAt = new Date('2026-12-18T08:01:00.000Z');

const conversationRow = {
  id: 'conversation-internal',
  publicId: conversationId,
  title: 'Review',
  createdAt,
  updatedAt,
  lastMessageAt: null,
};

const answer = {
  status: 'ANSWERED' as const,
  answer: 'One Task matched.',
  clarification: null,
  highlights: ['One active Task.'],
  references: { tasks: [], operations: null },
  confidence: 'HIGH' as const,
  limitations: [],
  meta: {
    provider: 'gemini',
    model: 'gemini-test',
    attempts: 2,
    latencyMs: 120,
    intent: 'TASK_QUERY' as const,
  },
};

function viewer(role: UserRole = UserRole.MEMBER): OperixViewer {
  return {
    userId: 'viewer-db',
    role,
    status: UserStatus.ACTIVE,
    scope: { type: 'GLOBAL' },
  };
}

function createHarness() {
  const prisma = {
    user: { findUnique: jestApi.fn() },
    assistantConversation: {
      create: jestApi.fn(),
      findMany: jestApi.fn(),
      count: jestApi.fn(),
      findFirst: jestApi.fn(),
      updateMany: jestApi.fn(),
      deleteMany: jestApi.fn(),
    },
    assistantMessage: {
      findMany: jestApi.fn(),
      count: jestApi.fn(),
      create: jestApi.fn(),
    },
    $transaction: jestApi.fn(),
  };
  const askWithHistory = jestApi.fn().mockResolvedValue(answer);
  const assistantService = { askWithHistory } as unknown as AssistantService;
  const aiService = {
    assertEnabled: jestApi.fn(),
    getProviderName: jestApi.fn().mockReturnValue('gemini'),
  } as unknown as AiService;
  const service = new AssistantConversationService(
    prisma as unknown as PrismaService,
    assistantService,
    aiService,
  );
  return { service, prisma, askWithHistory, aiService };
}

describe('AssistantConversationService', () => {
  it('creates a conversation owned by the authenticated viewer with the default title', async () => {
    const test = createHarness();
    test.prisma.assistantConversation.create.mockResolvedValue(conversationRow);

    const result = await test.service.createConversation(viewer(), {});

    expect(test.prisma.assistantConversation.create).toHaveBeenCalledWith({
      data: { ownerId: 'viewer-db', title: 'New conversation' },
      select: {
        publicId: true,
        title: true,
        createdAt: true,
        updatedAt: true,
        lastMessageAt: true,
      },
    });
    expect(result).toEqual({
      id: conversationId,
      title: 'Review',
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
      lastMessageAt: null,
    });
  });

  it('rejects blank or oversized titles without writing', async () => {
    const test = createHarness();
    await expect(
      test.service.createConversation(viewer(), { title: '   ' }),
    ).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    await expect(
      test.service.createConversation(viewer(), { title: 'x'.repeat(81) }),
    ).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(test.prisma.assistantConversation.create).not.toHaveBeenCalled();
  });

  it('lists only the viewer conversations with deterministic pagination', async () => {
    const test = createHarness();
    test.prisma.assistantConversation.findMany.mockResolvedValue([
      conversationRow,
    ]);
    test.prisma.assistantConversation.count.mockResolvedValue(1);

    const result = await test.service.listConversations(viewer(), {
      page: 2,
      limit: 1,
    });

    expect(test.prisma.assistantConversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerId: 'viewer-db' },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip: 1,
        take: 1,
      }),
    );
    expect(result.meta).toEqual({
      page: 2,
      limit: 1,
      total: 1,
      totalPages: 1,
    });
  });

  it('hides another account conversation behind a privacy-safe 404', async () => {
    const test = createHarness();
    test.prisma.assistantConversation.findFirst.mockResolvedValue(null);

    await expect(
      test.service.getConversation(viewer(), conversationId),
    ).rejects.toMatchObject({
      response: { code: 'ASSISTANT_CONVERSATION_NOT_FOUND' },
    });
    expect(test.prisma.assistantConversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { publicId: conversationId, ownerId: 'viewer-db' },
      }),
    );
  });

  it('requires explicit confirmation before deleting and never deletes another owner rows', async () => {
    const test = createHarness();
    await expect(
      test.service.deleteConversation(viewer(), conversationId, {
        confirm: false,
      }),
    ).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(test.prisma.assistantConversation.deleteMany).not.toHaveBeenCalled();

    test.prisma.assistantConversation.deleteMany.mockResolvedValue({
      count: 0,
    });
    await expect(
      test.service.deleteConversation(viewer(), conversationId, {
        confirm: true,
      }),
    ).rejects.toMatchObject({
      response: { code: 'ASSISTANT_CONVERSATION_NOT_FOUND' },
    });
    expect(test.prisma.assistantConversation.deleteMany).toHaveBeenCalledWith({
      where: { publicId: conversationId, ownerId: 'viewer-db' },
    });
  });

  it('lists owned conversation history in sequence order and maps public identifiers', async () => {
    const test = createHarness();
    test.prisma.assistantConversation.findFirst.mockResolvedValue(
      conversationRow,
    );
    test.prisma.assistantMessage.findMany.mockResolvedValue([
      {
        publicId: messageId,
        sequence: 1,
        role: AssistantMessageRole.ASSISTANT,
        content: 'One Task matched.',
        response: answer,
        createdAt,
      },
    ]);
    test.prisma.assistantMessage.count.mockResolvedValue(1);

    const result = await test.service.listMessages(viewer(), conversationId, {
      page: 1,
      limit: 20,
    });

    expect(test.prisma.assistantMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId: 'conversation-internal' },
        orderBy: { sequence: 'asc' },
      }),
    );
    expect(result.data[0]).toMatchObject({
      id: messageId,
      conversationId,
      sequence: 1,
      role: AssistantMessageRole.ASSISTANT,
      response: answer,
    });
  });

  it('sends bounded history to the existing assistant pipeline and persists a pair atomically', async () => {
    const test = createHarness();
    test.prisma.user.findUnique.mockResolvedValue({
      status: UserStatus.ACTIVE,
    });
    test.prisma.assistantConversation.findFirst.mockResolvedValue(
      conversationRow,
    );
    test.prisma.assistantMessage.findMany.mockResolvedValue([
      { role: AssistantMessageRole.ASSISTANT, content: 'Previous answer' },
      { role: AssistantMessageRole.USER, content: 'Previous question' },
    ]);
    const updateCalls: {
      where: unknown;
      data: {
        sequenceCounter?: unknown;
        lastMessageAt?: unknown;
        updatedAt?: unknown;
      };
    }[] = [];
    const createCalls: { data: Record<string, unknown> }[] = [];
    const tx = {
      user: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ status: UserStatus.ACTIVE }),
      },
      assistantConversation: {
        updateMany: jestApi.fn(
          (args: {
            where: unknown;
            data: {
              sequenceCounter?: unknown;
              lastMessageAt?: unknown;
              updatedAt?: unknown;
            };
          }) => {
            updateCalls.push(args);
            return Promise.resolve({ count: 1 });
          },
        ),
        findUnique: jestApi.fn().mockResolvedValue({
          ...conversationRow,
          lastMessageAt: updatedAt,
          sequenceCounter: 4,
        }),
      },
      assistantMessage: {
        create: jestApi.fn((args: { data: Record<string, unknown> }) => {
          createCalls.push(args);
          if (createCalls.length === 1) {
            return Promise.resolve({
              publicId: messageId,
              sequence: 3,
              role: AssistantMessageRole.USER,
              content: 'What about urgent Tasks?',
              response: null,
              createdAt: updatedAt,
            });
          }
          return Promise.resolve({
            publicId: messageId,
            sequence: 4,
            role: AssistantMessageRole.ASSISTANT,
            content: 'One Task matched.',
            response: answer,
            createdAt: updatedAt,
          });
        }),
      },
    };
    test.prisma.$transaction.mockImplementation(
      (callback: (client: typeof tx) => unknown) => callback(tx),
    );

    const result = await test.service.sendMessage(viewer(), conversationId, {
      content: '  What about urgent Tasks?  ',
    });

    expect(test.askWithHistory).toHaveBeenCalledWith(
      viewer(),
      'What about urgent Tasks?',
      [
        { role: 'USER', content: 'Previous question' },
        { role: 'ASSISTANT', content: 'Previous answer' },
      ],
    );
    expect(updateCalls[0]?.where).toEqual({
      id: 'conversation-internal',
      publicId: conversationId,
      ownerId: 'viewer-db',
    });
    expect(updateCalls[0]?.data.sequenceCounter).toEqual({ increment: 2 });
    expect(updateCalls[0]?.data.lastMessageAt).toBeInstanceOf(Date);
    expect(createCalls[0]?.data).toMatchObject({
      sequence: 3,
      role: AssistantMessageRole.USER,
      content: 'What about urgent Tasks?',
    });
    expect(createCalls[1]?.data).toMatchObject({
      sequence: 4,
      role: AssistantMessageRole.ASSISTANT,
      content: 'One Task matched.',
      answerStatus: AssistantAnswerStatus.ANSWERED,
      response: answer,
    });
    expect(result.userMessage.sequence).toBe(3);
    expect(result.assistantMessage.sequence).toBe(4);
    expect(result.assistantMessage.response).toEqual(answer);
  });

  it('stores nothing when the provider pipeline fails', async () => {
    const test = createHarness();
    test.prisma.user.findUnique.mockResolvedValue({
      status: UserStatus.ACTIVE,
    });
    test.prisma.assistantConversation.findFirst.mockResolvedValue(
      conversationRow,
    );
    test.prisma.assistantMessage.findMany.mockResolvedValue([]);
    test.askWithHistory.mockRejectedValue(new Error('mock provider failure'));

    await expect(
      test.service.sendMessage(viewer(), conversationId, {
        content: 'Show my Tasks',
      }),
    ).rejects.toThrow('mock provider failure');
    expect(test.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not store when the account is suspended during generation', async () => {
    const test = createHarness();
    test.prisma.user.findUnique.mockResolvedValue({
      status: UserStatus.ACTIVE,
    });
    test.prisma.assistantConversation.findFirst.mockResolvedValue(
      conversationRow,
    );
    test.prisma.assistantMessage.findMany.mockResolvedValue([]);
    const tx = {
      user: {
        findUnique: jestApi
          .fn()
          .mockResolvedValue({ status: UserStatus.SUSPENDED }),
      },
      assistantConversation: {
        updateMany: jestApi.fn(),
        findUnique: jestApi.fn(),
      },
      assistantMessage: { create: jestApi.fn() },
    };
    test.prisma.$transaction.mockImplementation(
      (callback: (client: typeof tx) => unknown) => callback(tx),
    );

    await expect(
      test.service.sendMessage(viewer(), conversationId, {
        content: 'Show my Tasks',
      }),
    ).rejects.toMatchObject({ response: { code: 'ACCOUNT_SUSPENDED' } });
    expect(tx.assistantConversation.updateMany).not.toHaveBeenCalled();
    expect(tx.assistantMessage.create).not.toHaveBeenCalled();
  });

  it('returns AI_DISABLED before history or persistence when AI is disabled', async () => {
    const test = createHarness();
    test.prisma.user.findUnique.mockResolvedValue({
      status: UserStatus.ACTIVE,
    });
    test.prisma.assistantConversation.findFirst.mockResolvedValue(
      conversationRow,
    );
    test.aiService.assertEnabled = jestApi.fn(() => {
      throw new Error('AI_DISABLED');
    });

    await expect(
      test.service.sendMessage(viewer(), conversationId, {
        content: 'Show my Tasks',
      }),
    ).rejects.toThrow('AI_DISABLED');
    expect(test.askWithHistory).not.toHaveBeenCalled();
    expect(test.prisma.$transaction).not.toHaveBeenCalled();
  });
});
