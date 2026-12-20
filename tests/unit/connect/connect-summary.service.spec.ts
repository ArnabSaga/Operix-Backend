import { HttpStatus } from '@nestjs/common';
import {
  ChatChannelVisibility,
  ChatConversationType,
  ChatParticipantRole,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { PrismaService } from '../../../src/database/prisma.service';
import type { AiGenerationRequest } from '../../../src/shared/ai/ai.interface';
import type { AiService } from '../../../src/shared/ai/ai.service';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import { APP_ERROR_CODE } from '../../../src/shared/errors/app-error-code.constant';
import { AppException } from '../../../src/shared/errors/app.exception';
import type {
  ChatAccessService,
  ReadableConversation,
} from '../../../src/modules/connect/chat-access.service';
import { CONNECT_ERROR_CODE } from '../../../src/modules/connect/connect.constant';
import {
  CONNECT_SUMMARY_CHARACTER_LIMIT_LIMITATION,
  CONNECT_SUMMARY_LAST_50_LIMITATION,
  CONNECT_SUMMARY_MESSAGE_LIMIT_LIMITATION,
  CONNECT_SUMMARY_RANGE,
} from '../../../src/modules/connect/connect-summary.constant';
import { ConnectSummaryService } from '../../../src/modules/connect/connect-summary.service';
import type { ConnectSummaryCooldown } from '../../../src/modules/connect/connect-summary-cooldown';
import type { SummarizeConversationDto } from '../../../src/modules/connect/dto/summarize-conversation.dto';

const jestApi: typeof jest = import.meta.jest as unknown as typeof jest;

const VIEWER: OperixViewer = {
  userId: 'member-a',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-a' },
};

const CONVERSATION: ReadableConversation = {
  id: 'conversation-internal',
  publicId: '11111111-1111-4111-8111-111111111111',
  type: ChatConversationType.DIRECT,
  directUserOneId: 'member-a',
  directUserTwoId: 'member-b',
  sequenceCounter: 5n,
  lastMessageAt: null,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  directUserOne: { id: 'member-a', status: UserStatus.ACTIVE },
  directUserTwo: { id: 'member-b', status: UserStatus.ACTIVE },
  channel: null,
  participantRole: ChatParticipantRole.MEMBER,
};

const VALID_TEXT = JSON.stringify({
  summary: 'The team agreed to prepare the batch report.',
  highlights: ['The report owner was confirmed.'],
  actionItems: [
    {
      action: 'Prepare the batch report.',
      ownerMentioned: '',
      dueDateMentioned: '',
      sourceSequences: [],
    },
  ],
  limitations: [],
});

function message(
  sequence: number,
  body: string,
  authorName = 'Member B',
  createdAt = new Date('2026-12-14T08:00:00.000Z'),
) {
  return {
    sequence: BigInt(sequence),
    body,
    createdAt,
    author: { name: authorName },
  };
}

function createPrisma() {
  return {
    user: {
      findUnique: jestApi.fn().mockResolvedValue({ status: UserStatus.ACTIVE }),
    },
    chatReadPosition: {
      findUnique: jestApi.fn().mockResolvedValue(null),
    },
    chatMessage: {
      findMany: jestApi.fn().mockResolvedValue([]),
    },
  };
}

function createAiService() {
  return {
    assertEnabled: jestApi.fn(),
    getTimeoutMs: jestApi.fn().mockReturnValue(30_000),
    getProviderName: jestApi.fn().mockReturnValue('gemini'),
    generate: jestApi.fn(),
  };
}

function createAccess() {
  return {
    loadReadableConversation: jestApi.fn().mockResolvedValue(CONVERSATION),
  };
}

function createCooldown() {
  return { assertAllowed: jestApi.fn() };
}

function createService(input?: {
  prisma?: ReturnType<typeof createPrisma>;
  access?: ReturnType<typeof createAccess>;
  ai?: ReturnType<typeof createAiService>;
  cooldown?: ReturnType<typeof createCooldown>;
}) {
  const prisma = input?.prisma ?? createPrisma();
  const access = input?.access ?? createAccess();
  const ai = input?.ai ?? createAiService();
  const cooldown = input?.cooldown ?? createCooldown();
  const service = new ConnectSummaryService(
    prisma as unknown as PrismaService,
    access as unknown as ChatAccessService,
    ai as unknown as AiService,
    cooldown as unknown as ConnectSummaryCooldown,
  );

  return { service, prisma, access, ai, cooldown };
}

function dto(
  overrides: Partial<SummarizeConversationDto> = {},
): SummarizeConversationDto {
  return {
    range: CONNECT_SUMMARY_RANGE.LAST_50,
    ...overrides,
  };
}

function firstAiRequest(
  ai: ReturnType<typeof createAiService>,
): AiGenerationRequest {
  const calls = ai.generate.mock.calls as unknown as [AiGenerationRequest][];
  const first = calls[0];

  if (!first) {
    throw new Error('The AI provider was not called.');
  }

  return first[0];
}

interface MessageQuery {
  where: Record<string, unknown>;
  orderBy?: unknown;
  take?: number;
}

function firstMessageQuery(
  prisma: ReturnType<typeof createPrisma>,
): MessageQuery {
  const calls = prisma.chatMessage.findMany.mock.calls as unknown as [
    MessageQuery,
  ][];
  const first = calls[0];

  if (!first) {
    throw new Error('The message query was not executed.');
  }

  return first[0];
}

async function expectRejects(
  promise: Promise<unknown>,
  expected: { status: number; code: string },
): Promise<void> {
  try {
    await promise;
    throw new Error('Expected the operation to fail.');
  } catch (error) {
    expect(error).toBeInstanceOf(AppException);
    const exception = error as AppException;
    expect(exception.getStatus()).toBe(expected.status);
    expect(exception.getResponse()).toMatchObject({ code: expected.code });
  }
}

describe('ConnectSummaryService', () => {
  afterEach(() => {
    jestApi.useRealTimers();
  });

  it('summarizes an authorized conversation using only its messages', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue([
      message(2, 'Second message', 'Admin B'),
      message(1, 'First message', 'Member A'),
    ]);
    const ai = createAiService();
    ai.generate.mockResolvedValue({
      text: VALID_TEXT,
      model: 'gemini-2.5-flash',
    });

    const { service, access, cooldown } = createService({ prisma, ai });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto(),
    );

    expect(result).toMatchObject({
      conversationId: CONVERSATION.publicId,
      range: CONNECT_SUMMARY_RANGE.LAST_50,
      isEmpty: false,
      window: { from: null, to: null },
      messages: {
        count: 2,
        truncated: false,
        firstSequence: '1',
        lastSequence: '2',
        firstMessageAt: '2026-12-14T08:00:00.000Z',
        lastMessageAt: '2026-12-14T08:00:00.000Z',
        limits: { maxMessages: 200, maxCharacters: 20_000 },
      },
      summary: 'The team agreed to prepare the batch report.',
      highlights: ['The report owner was confirmed.'],
      actionItems: [
        {
          action: 'Prepare the batch report.',
          ownerMentioned: null,
          dueDateMentioned: null,
          sourceSequences: [],
        },
      ],
      meta: {
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        attempts: 1,
        latencyMs: expect.any(Number) as number,
      },
    });
    expect(result.limitations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('advisory only'),
        expect.stringContaining('No Task, Notification'),
      ]),
    );

    // The internal cuid, participant ids and internal author ids never leave.
    const serialized = JSON.stringify(result);

    for (const privateValue of [
      'conversation-internal',
      'member-a',
      'member-b',
    ]) {
      expect(serialized).not.toContain(privateValue);
    }

    expect(access.loadReadableConversation).toHaveBeenCalledTimes(2);
    expect(access.loadReadableConversation).toHaveBeenCalledWith(
      prisma,
      VIEWER,
      CONVERSATION.publicId,
    );
    expect(prisma.chatMessage.findMany).toHaveBeenCalledWith({
      where: { conversationId: CONVERSATION.id },
      select: expect.anything() as object,
      orderBy: { sequence: 'desc' },
      take: 51,
    });
    expect(cooldown.assertAllowed).toHaveBeenCalledWith(
      VIEWER.userId,
      CONVERSATION.publicId,
    );

    const request = firstAiRequest(ai);

    expect(request.userPrompt).toContain('First message');
    expect(request.userPrompt).toContain('Second message');
    expect(request.userPrompt).not.toContain('conversation-internal');
    expect(request.responseJsonSchema).toBeDefined();
  });

  it('returns an empty result without calling the provider or cooldown', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue([]);

    const { service, ai, cooldown } = createService({ prisma });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto(),
    );

    expect(result).toMatchObject({
      isEmpty: true,
      summary: null,
      highlights: [],
      actionItems: [],
      messages: {
        count: 0,
        truncated: false,
        firstSequence: null,
        lastSequence: null,
      },
      meta: { provider: null, model: null, attempts: 0, latencyMs: 0 },
    });
    expect(result.limitations).toEqual(
      expect.arrayContaining([expect.stringContaining('No messages matched')]),
    );
    expect(ai.generate).not.toHaveBeenCalled();
    expect(cooldown.assertAllowed).not.toHaveBeenCalled();
  });

  it('keeps the latest 50 messages and reports the fixed-window truncation', async () => {
    const prisma = createPrisma();
    const rows = Array.from({ length: 51 }, (_, index) =>
      message(51 - index, `message ${51 - index}`),
    );
    prisma.chatMessage.findMany.mockResolvedValue(rows);
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, ai });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto(),
    );

    expect(result.messages.count).toBe(50);
    expect(result.messages.truncated).toBe(true);
    expect(result.messages.firstSequence).toBe('2');
    expect(result.messages.lastSequence).toBe('51');
    expect(result.limitations).toContain(CONNECT_SUMMARY_LAST_50_LIMITATION);

    const prompt = firstAiRequest(ai).userPrompt;

    expect(prompt).toContain('message 51');
    expect(prompt).toContain('message 2');
    expect(prompt).not.toContain('"message 1"');
  });

  it('keeps the newest 200 messages for a non-LAST_50 range and discloses it', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue(
      Array.from({ length: 201 }, (_, index) =>
        message(201 - index, `message ${201 - index}`),
      ),
    );
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, ai });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto({ range: CONNECT_SUMMARY_RANGE.TODAY }),
    );

    expect(firstMessageQuery(prisma)).toMatchObject({
      orderBy: { sequence: 'desc' },
      take: 201,
    });
    expect(result.messages).toMatchObject({
      count: 200,
      truncated: true,
      firstSequence: '2',
      lastSequence: '201',
    });
    expect(result.limitations).toContain(
      CONNECT_SUMMARY_MESSAGE_LIMIT_LIMITATION,
    );

    const prompt = firstAiRequest(ai).userPrompt;

    expect(prompt).toContain('message 201');
    expect(prompt).toContain('message 2');
    expect(prompt).not.toContain('"message 1"');
  });

  it('uses the persisted read position and excludes the viewer from UNREAD', async () => {
    const prisma = createPrisma();
    prisma.chatReadPosition.findUnique.mockResolvedValue({
      lastReadSequence: 2n,
    });
    prisma.chatMessage.findMany.mockResolvedValue([
      message(5, 'newest'),
      message(4, 'middle'),
      message(3, 'oldest unread'),
    ]);
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, ai });
    await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto({ range: CONNECT_SUMMARY_RANGE.UNREAD }),
    );

    expect(prisma.chatReadPosition.findUnique).toHaveBeenCalledWith({
      where: {
        conversationId_userId: {
          conversationId: CONVERSATION.id,
          userId: VIEWER.userId,
        },
      },
      select: { lastReadSequence: true },
    });
    expect(firstMessageQuery(prisma)).toMatchObject({
      where: {
        conversationId: CONVERSATION.id,
        sequence: { gt: 2n },
        authorId: { not: VIEWER.userId },
      },
      orderBy: { sequence: 'desc' },
      take: 201,
    });
  });

  it('clamps a future read cursor instead of trusting it', async () => {
    const prisma = createPrisma();
    prisma.chatReadPosition.findUnique.mockResolvedValue({
      lastReadSequence: 99n,
    });
    prisma.chatMessage.findMany.mockResolvedValue([]);

    const { service } = createService({ prisma });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto({ range: CONNECT_SUMMARY_RANGE.UNREAD }),
    );

    expect(firstMessageQuery(prisma)).toMatchObject({
      where: {
        sequence: { gt: CONVERSATION.sequenceCounter },
      },
    });
    expect(result.isEmpty).toBe(true);
  });

  it('clamps a negative read cursor instead of trusting it', async () => {
    const prisma = createPrisma();
    prisma.chatReadPosition.findUnique.mockResolvedValue({
      lastReadSequence: -5n,
    });
    prisma.chatMessage.findMany.mockResolvedValue([]);

    const { service } = createService({ prisma });
    await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto({ range: CONNECT_SUMMARY_RANGE.UNREAD }),
    );

    expect(firstMessageQuery(prisma)).toMatchObject({
      where: {
        sequence: { gt: 0n },
      },
    });
  });

  it('uses UTC boundaries for TODAY', async () => {
    jestApi.useFakeTimers().setSystemTime(new Date('2026-12-14T15:30:00.000Z'));
    const prisma = createPrisma();
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, ai });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto({ range: CONNECT_SUMMARY_RANGE.TODAY }),
    );

    const call = firstMessageQuery(prisma) as unknown as {
      where: { createdAt: { gte: Date; lte: Date } };
    };

    expect(call.where.createdAt.gte.toISOString()).toBe(
      '2026-12-14T00:00:00.000Z',
    );
    expect(call.where.createdAt.lte.toISOString()).toBe(
      '2026-12-14T15:30:00.000Z',
    );
    expect(result.window).toEqual({
      from: '2026-12-14T00:00:00.000Z',
      to: '2026-12-14T15:30:00.000Z',
    });
  });

  it('applies inclusive custom bounds and echoes the resolved window', async () => {
    const prisma = createPrisma();
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, ai });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto({
        range: CONNECT_SUMMARY_RANGE.CUSTOM,
        from: '2026-12-01T06:00:00+06:00',
        to: '2026-12-02T00:00:00Z',
      }),
    );

    const call = firstMessageQuery(prisma) as unknown as {
      where: { createdAt: { gte: Date; lte: Date } };
    };

    expect(call.where.createdAt.gte.toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
    expect(call.where.createdAt.lte.toISOString()).toBe(
      '2026-12-02T00:00:00.000Z',
    );
    expect(result.window).toEqual({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
    });
  });

  it('rejects a reversed, oversized or zone-less custom window', async () => {
    const { service } = createService();

    await expectRejects(
      service.summarizeConversation(
        VIEWER,
        CONVERSATION.publicId,
        dto({
          range: CONNECT_SUMMARY_RANGE.CUSTOM,
          from: '2026-12-02T00:00:00Z',
          to: '2026-12-01T00:00:00Z',
        }),
      ),
      {
        status: HttpStatus.BAD_REQUEST,
        code: CONNECT_ERROR_CODE.SUMMARY_RANGE_INVALID,
      },
    );

    await expectRejects(
      service.summarizeConversation(
        VIEWER,
        CONVERSATION.publicId,
        dto({
          range: CONNECT_SUMMARY_RANGE.CUSTOM,
          from: '2026-01-01T00:00:00Z',
          to: '2026-03-01T00:00:00Z',
        }),
      ),
      {
        status: HttpStatus.BAD_REQUEST,
        code: CONNECT_ERROR_CODE.SUMMARY_WINDOW_TOO_LARGE,
      },
    );

    await expectRejects(
      service.summarizeConversation(
        VIEWER,
        CONVERSATION.publicId,
        dto({
          range: CONNECT_SUMMARY_RANGE.CUSTOM,
          from: '2026-12-01T00:00:00',
          to: '2026-12-02T00:00:00Z',
        }),
      ),
      {
        status: HttpStatus.BAD_REQUEST,
        code: CONNECT_ERROR_CODE.SUMMARY_RANGE_INVALID,
      },
    );
  });

  it('rejects custom bounds on another range and missing custom bounds', async () => {
    const { service } = createService();

    await expectRejects(
      service.summarizeConversation(
        VIEWER,
        CONVERSATION.publicId,
        dto({ from: '2026-12-01T00:00:00Z' }),
      ),
      {
        status: HttpStatus.BAD_REQUEST,
        code: CONNECT_ERROR_CODE.SUMMARY_RANGE_INVALID,
      },
    );

    await expectRejects(
      service.summarizeConversation(
        VIEWER,
        CONVERSATION.publicId,
        dto({ range: CONNECT_SUMMARY_RANGE.CUSTOM }),
      ),
      {
        status: HttpStatus.BAD_REQUEST,
        code: CONNECT_ERROR_CODE.SUMMARY_RANGE_INVALID,
      },
    );
  });

  it('stops before any message read when the conversation is unauthorized', async () => {
    const prisma = createPrisma();
    const access = createAccess();
    access.loadReadableConversation.mockRejectedValue(
      new AppException(
        HttpStatus.NOT_FOUND,
        CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
        'Conversation not found.',
      ),
    );
    const ai = createAiService();

    const { service } = createService({ prisma, access, ai });

    await expectRejects(
      service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto()),
      {
        status: HttpStatus.NOT_FOUND,
        code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
      },
    );
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
    expect(ai.assertEnabled).not.toHaveBeenCalled();
    expect(ai.generate).not.toHaveBeenCalled();
  });

  it.each([
    [UserStatus.SUSPENDED, APP_ERROR_CODE.ACCOUNT_SUSPENDED],
    [UserStatus.INACTIVE, APP_ERROR_CODE.ACCOUNT_INACTIVE],
  ])('rejects a %s account before authorization', async (status, code) => {
    const prisma = createPrisma();
    prisma.user.findUnique.mockResolvedValue({ status });
    const access = createAccess();

    const { service } = createService({ prisma, access });

    await expectRejects(
      service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto()),
      { status: HttpStatus.FORBIDDEN, code },
    );
    expect(access.loadReadableConversation).not.toHaveBeenCalled();
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it('propagates AI_DISABLED before selecting messages', async () => {
    const prisma = createPrisma();
    const ai = createAiService();
    ai.assertEnabled.mockImplementation(() => {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        APP_ERROR_CODE.AI_DISABLED,
        'AI features are disabled.',
      );
    });

    const { service } = createService({ prisma, ai });

    await expectRejects(
      service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto()),
      {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: APP_ERROR_CODE.AI_DISABLED,
      },
    );
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it('drops the oldest messages when the character cap is exceeded', async () => {
    const prisma = createPrisma();
    const body = 'x'.repeat(4_000);
    prisma.chatMessage.findMany.mockResolvedValue([
      message(6, body),
      message(5, body),
      message(4, body),
      message(3, body),
      message(2, body),
      message(1, body),
    ]);
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, ai });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto(),
    );

    expect(result.messages.count).toBe(5);
    expect(result.messages.truncated).toBe(true);
    expect(result.messages.firstSequence).toBe('2');
    expect(result.messages.lastSequence).toBe('6');
    expect(result.limitations).toContain(
      CONNECT_SUMMARY_CHARACTER_LIMIT_LIMITATION,
    );

    const prompt = firstAiRequest(ai).userPrompt;

    expect(prompt).not.toContain('"sequence":"1"');
    expect(prompt).toContain('"sequence":"2"');
  });

  it('retries invalid output once and then succeeds', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue([message(1, 'hello')]);
    const ai = createAiService();
    ai.generate
      .mockResolvedValueOnce({ text: 'not json', model: 'model' })
      .mockResolvedValueOnce({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, ai });
    const result = await service.summarizeConversation(
      VIEWER,
      CONVERSATION.publicId,
      dto(),
    );

    expect(result.meta.attempts).toBe(2);
    expect(ai.generate).toHaveBeenCalledTimes(2);
  });

  it('rejects an unusable response after the retry budget', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue([message(1, 'hello')]);
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: 'not json', model: 'model' });

    const { service } = createService({ prisma, ai });

    await expectRejects(
      service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto()),
      {
        status: HttpStatus.BAD_GATEWAY,
        code: APP_ERROR_CODE.AI_RESPONSE_INVALID,
      },
    );
    expect(ai.generate).toHaveBeenCalledTimes(2);
  });

  it('does not retry a provider failure', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue([message(1, 'hello')]);
    const ai = createAiService();
    ai.generate.mockRejectedValue(
      new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        APP_ERROR_CODE.AI_PROVIDER_UNAVAILABLE,
        'The AI provider is unavailable.',
      ),
    );

    const { service } = createService({ prisma, ai });

    await expectRejects(
      service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto()),
      {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: APP_ERROR_CODE.AI_PROVIDER_UNAVAILABLE,
      },
    );
    expect(ai.generate).toHaveBeenCalledTimes(1);
  });

  it('fails closed when membership is revoked during generation', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue([message(1, 'hello')]);
    const access = createAccess();
    access.loadReadableConversation
      .mockResolvedValueOnce(CONVERSATION)
      .mockRejectedValueOnce(
        new AppException(
          HttpStatus.NOT_FOUND,
          CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
          'Conversation not found.',
        ),
      );
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, access, ai });

    await expectRejects(
      service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto()),
      {
        status: HttpStatus.NOT_FOUND,
        code: CONNECT_ERROR_CODE.CONVERSATION_NOT_FOUND,
      },
    );
    expect(ai.generate).toHaveBeenCalledTimes(1);
    expect(access.loadReadableConversation).toHaveBeenCalledTimes(2);
  });

  it('fails closed when the account is suspended during generation', async () => {
    const prisma = createPrisma();
    prisma.user.findUnique
      .mockResolvedValueOnce({ status: UserStatus.ACTIVE })
      .mockResolvedValueOnce({ status: UserStatus.SUSPENDED });
    prisma.chatMessage.findMany.mockResolvedValue([message(1, 'hello')]);
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service, access } = createService({ prisma, ai });

    await expectRejects(
      service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto()),
      {
        status: HttpStatus.FORBIDDEN,
        code: APP_ERROR_CODE.ACCOUNT_SUSPENDED,
      },
    );
    // The recheck stops before the second read gate call.
    expect(access.loadReadableConversation).toHaveBeenCalledTimes(1);
  });

  it('uses the channel name as the prompt title for a channel conversation', async () => {
    const prisma = createPrisma();
    prisma.chatMessage.findMany.mockResolvedValue([message(1, 'hello')]);
    const access = createAccess();
    access.loadReadableConversation.mockResolvedValue({
      ...CONVERSATION,
      type: ChatConversationType.CHANNEL,
      directUserOneId: null,
      directUserTwoId: null,
      directUserOne: null,
      directUserTwo: null,
      participantRole: ChatParticipantRole.ADMIN,
      channel: {
        id: 'channel-internal',
        conversationId: 'conversation-internal',
        name: 'Quality',
        description: null,
        visibility: ChatChannelVisibility.ORGANIZATION,
        teamId: null,
        ownerId: 'member-a',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        team: null,
        owner: {
          publicId: '22222222-2222-4222-8222-222222222222',
          name: 'Member A',
          role: UserRole.MEMBER,
          status: UserStatus.ACTIVE,
        },
      },
    });
    const ai = createAiService();
    ai.generate.mockResolvedValue({ text: VALID_TEXT, model: 'model' });

    const { service } = createService({ prisma, access, ai });
    await service.summarizeConversation(VIEWER, CONVERSATION.publicId, dto());

    const prompt = firstAiRequest(ai).userPrompt;

    expect(prompt).toContain('"title":"Quality"');
    expect(prompt).toContain('"type":"CHANNEL"');
  });
});
