import {
  ChatChannelVisibility,
  ChatConversationType,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import type { OperixViewer } from '../../../src/shared/auth/viewer.interface';
import {
  ChatAccessService,
  conversationNotFound,
} from '../../../src/modules/connect/chat-access.service';
import { ChatSearchService } from '../../../src/modules/connect/chat-search.service';
import type { SearchSqlRow } from '../../../src/modules/connect/connect-search.query';

const jestApi = import.meta.jest;

const viewer: OperixViewer = {
  userId: 'viewer-internal',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
  scope: { type: 'MEMBER', teamId: 'team-internal' },
};

function searchRow(overrides: Partial<SearchSqlRow> = {}): SearchSqlRow {
  return {
    messagePublicId: '44444444-4444-4444-8444-444444444444',
    sequence: 7n,
    body: 'the monthly invoice was approved',
    createdAt: new Date('2026-01-02T03:04:05.000Z'),
    conversationPublicId: '11111111-1111-4111-8111-111111111111',
    conversationType: ChatConversationType.DIRECT,
    counterpartPublicId: '22222222-2222-4222-8222-222222222222',
    counterpartName: 'Admin A',
    counterpartRole: UserRole.ADMIN,
    counterpartStatus: UserStatus.ACTIVE,
    channelName: null,
    channelVisibility: null,
    channelTeamPublicId: null,
    channelTeamName: null,
    authorPublicId: '33333333-3333-4333-8333-333333333333',
    authorName: 'Member A',
    authorRole: UserRole.MEMBER,
    authorStatus: UserStatus.ACTIVE,
    relevance: 0.06079271,
    ...overrides,
  };
}

function single<T>(items: readonly T[]): T {
  const [first] = items;

  if (first === undefined) {
    throw new Error('expected at least one item');
  }

  return first;
}

/** Reads the bound parameter values of the first SQL statement passed to the mock. */
function boundValues(prisma: { $queryRaw: jest.Mock }): unknown[] {
  const calls = prisma.$queryRaw.mock.calls as unknown[][];
  const statement = calls[0]?.[0] as { values?: unknown[] } | undefined;

  return statement?.values ?? [];
}

function createService(options: {
  conversation?: Record<string, unknown> | Error;
  sender?: { id: string } | null;
  rows?: SearchSqlRow[];
  total?: number;
}) {
  const access = {
    loadReadableConversation: jestApi.fn(() => {
      const conversation = options.conversation;
      if (conversation instanceof Error) {
        return Promise.reject(conversation);
      }
      return Promise.resolve(conversation ?? { id: 'conv-internal' });
    }),
  } as unknown as ChatAccessService;

  const prisma = {
    user: {
      findUnique: jestApi.fn().mockResolvedValue(options.sender ?? null),
    },
    $queryRaw: jestApi
      .fn()
      .mockResolvedValueOnce(options.rows ?? [])
      .mockResolvedValueOnce([{ total: options.total ?? 0 }]),
  };

  return {
    service: new ChatSearchService(prisma as never, access),
    prisma,
    access,
  };
}

describe('ChatSearchService.searchMessages', () => {
  it('maps authorized rows and reports pagination metadata', async () => {
    const { service, prisma } = createService({
      rows: [searchRow()],
      total: 12,
    });

    const result = await service.searchMessages(viewer, {
      q: 'invoice',
      page: 2,
      limit: 10,
    });

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(result.meta).toEqual({
      page: 2,
      limit: 10,
      total: 12,
      totalPages: 2,
      sort: 'relevance',
      query: 'invoice',
    });
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      messageId: '44444444-4444-4444-8444-444444444444',
      sequence: '7',
      createdAt: '2026-01-02T03:04:05.000Z',
      relevance: 0.060793,
      conversation: {
        id: '11111111-1111-4111-8111-111111111111',
        type: 'DIRECT',
        title: 'Admin A',
        channel: null,
        counterpart: {
          id: '22222222-2222-4222-8222-222222222222',
          name: 'Admin A',
        },
      },
      author: {
        id: '33333333-3333-4333-8333-333333333333',
        name: 'Member A',
      },
    });
  });

  it('never leaks an internal identifier into the response', async () => {
    const { service } = createService({ rows: [searchRow()], total: 1 });

    const result = await service.searchMessages(viewer, { q: 'invoice' });
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('viewer-internal');
    expect(serialized).not.toContain('conv-internal');
    expect(serialized).not.toContain('team-internal');
  });

  it('keeps the privacy-safe not-found contract for an inaccessible conversation filter', async () => {
    const { service, prisma } = createService({
      conversation: conversationNotFound(),
    });

    await expect(
      service.searchMessages(viewer, {
        conversationId: '11111111-1111-4111-8111-111111111111',
      }),
    ).rejects.toMatchObject({
      response: { code: 'CONNECT_CONVERSATION_NOT_FOUND' },
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('binds the authorized internal conversation id into the query', async () => {
    const { service, prisma } = createService({
      conversation: { id: 'conv-internal' },
      rows: [],
      total: 0,
    });

    await service.searchMessages(viewer, {
      conversationId: '11111111-1111-4111-8111-111111111111',
    });

    const values = boundValues(prisma);
    expect(values).toContain('conv-internal');
  });

  it('returns an empty page for an unknown sender without querying messages', async () => {
    const { service, prisma } = createService({ sender: null });

    const result = await service.searchMessages(viewer, {
      senderId: '22222222-2222-4222-8222-222222222222',
      q: 'invoice',
    });

    expect(result.data).toEqual([]);
    expect(result.meta.total).toBe(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('resolves and binds a known sender filter', async () => {
    const { service, prisma } = createService({
      sender: { id: 'sender-internal' },
      rows: [searchRow()],
      total: 1,
    });

    const result = await service.searchMessages(viewer, {
      senderId: '22222222-2222-4222-8222-222222222222',
    });

    const values = boundValues(prisma);
    expect(values).toContain('sender-internal');
    expect(result.meta.sort).toBe('newest');
    expect(result.meta.query).toBeNull();
    expect(single(result.data).relevance).toBeNull();
  });

  it('reports a null relevance for a filter-only browse even if the driver returns a number', async () => {
    const { service } = createService({
      rows: [searchRow({ relevance: null })],
      total: 1,
    });

    const result = await service.searchMessages(viewer, {});

    expect(single(result.data).relevance).toBeNull();
  });

  it('presents a channel hit with channel details and no counterpart', async () => {
    const { service } = createService({
      rows: [
        searchRow({
          conversationType: ChatConversationType.CHANNEL,
          counterpartPublicId: null,
          counterpartName: null,
          counterpartRole: null,
          counterpartStatus: null,
          channelName: 'Pharmacy',
          channelVisibility: ChatChannelVisibility.TEAM,
          channelTeamPublicId: '55555555-5555-4555-8555-555555555555',
          channelTeamName: 'Team A',
        }),
      ],
      total: 1,
    });

    const result = await service.searchMessages(viewer, { q: 'invoice' });

    expect(single(result.data).conversation).toEqual({
      id: '11111111-1111-4111-8111-111111111111',
      type: 'CHANNEL',
      title: 'Pharmacy',
      channel: {
        name: 'Pharmacy',
        visibility: 'TEAM',
        team: {
          id: '55555555-5555-4555-8555-555555555555',
          name: 'Team A',
        },
      },
      counterpart: null,
    });
  });
});
