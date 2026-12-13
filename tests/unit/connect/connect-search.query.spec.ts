import { HttpStatus } from '@nestjs/common';
import {
  ChatChannelVisibility,
  ChatConversationType,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums';
import {
  buildSearchExcerpt,
  buildSearchSql,
  extractSearchTerms,
  normalizeSearchFilters,
  type NormalizedSearchFilters,
  type SearchSqlRow,
} from '../../../src/modules/connect/connect-search.query';
import {
  CONNECT_ERROR_CODE,
  CONNECT_SEARCH_DEFAULT_PAGE_SIZE,
  CONNECT_SEARCH_MAX_PAGE_SIZE,
} from '../../../src/modules/connect/connect.constant';

function sqlText(sql: unknown): string {
  return (sql as { text: string }).text;
}

function sqlValues(sql: unknown): unknown[] {
  return (sql as { values: unknown[] }).values;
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

const baseFilters: NormalizedSearchFilters = {
  text: null,
  from: null,
  to: null,
  sort: 'newest',
  page: 1,
  limit: CONNECT_SEARCH_DEFAULT_PAGE_SIZE,
  skip: 0,
};

describe('CONNECT-B4 search filter normalization', () => {
  it('defaults to newest-first browse with no text', () => {
    expect(normalizeSearchFilters({})).toEqual({
      text: null,
      from: null,
      to: null,
      sort: 'newest',
      page: 1,
      limit: CONNECT_SEARCH_DEFAULT_PAGE_SIZE,
      skip: 0,
    });
  });

  it('treats a blank query as no text query', () => {
    expect(normalizeSearchFilters({ q: '   ' }).text).toBeNull();
    expect(normalizeSearchFilters({ q: '  invoice ' }).text).toBe('invoice');
  });

  it('defaults to relevance when text is present', () => {
    expect(normalizeSearchFilters({ q: 'invoice' }).sort).toBe('relevance');
  });

  it('honours an explicit sort over the default', () => {
    expect(normalizeSearchFilters({ q: 'invoice', sort: 'oldest' }).sort).toBe(
      'oldest',
    );
    expect(normalizeSearchFilters({ q: 'invoice', sort: 'newest' }).sort).toBe(
      'newest',
    );
  });

  it('degrades an explicit relevance sort without text to newest', () => {
    expect(normalizeSearchFilters({ sort: 'relevance' }).sort).toBe('newest');
  });

  it('clamps the page size and derives the offset', () => {
    const filters = normalizeSearchFilters({
      page: 3,
      limit: CONNECT_SEARCH_MAX_PAGE_SIZE + 500,
    });

    expect(filters.limit).toBe(CONNECT_SEARCH_MAX_PAGE_SIZE);
    expect(filters.skip).toBe(2 * CONNECT_SEARCH_MAX_PAGE_SIZE);
  });

  it('rejects an inverted date range', () => {
    try {
      normalizeSearchFilters({
        from: '2026-12-31T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
      });
      throw new Error('expected a rejection');
    } catch (error) {
      expectAppException(
        error,
        HttpStatus.BAD_REQUEST,
        CONNECT_ERROR_CODE.SEARCH_RANGE_INVALID,
      );
    }
  });

  it('rejects an unparsable date bound', () => {
    try {
      normalizeSearchFilters({ from: 'not-a-date' });
      throw new Error('expected a rejection');
    } catch (error) {
      expectAppException(error, HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR');
    }
  });

  it('keeps inclusive bounds as absolute instants', () => {
    const filters = normalizeSearchFilters({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-01T00:00:00.000Z',
    });

    expect(filters.from?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(filters.to?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('interprets a timezone-less bound as UTC, not as the host zone', () => {
    expect(
      normalizeSearchFilters({
        from: '2026-05-01T09:30:00',
      }).from?.toISOString(),
    ).toBe('2026-05-01T09:30:00.000Z');
    expect(
      normalizeSearchFilters({ from: '2026-05-01' }).from?.toISOString(),
    ).toBe('2026-05-01T00:00:00.000Z');
  });
});

describe('CONNECT-B4 search SQL construction', () => {
  it('binds the query text as a parameter and never interpolates it', () => {
    const attack = `' OR 1=1; DROP TABLE "chat_message"; --`;
    const { rowsSql } = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, text: attack, sort: 'relevance' },
      conversationInternalId: null,
      senderInternalId: null,
    });

    expect(sqlText(rowsSql)).not.toContain('DROP TABLE');
    expect(sqlValues(rowsSql)).toContain(attack);
  });

  it('uses the CONNECT-B1 indexable full-text expression', () => {
    const { rowsSql } = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, text: 'invoice', sort: 'relevance' },
      conversationInternalId: null,
      senderInternalId: null,
    });

    expect(sqlText(rowsSql)).toContain(
      `to_tsvector('simple', m."body") @@ websearch_to_tsquery('simple', $`,
    );
  });

  it('authorizes inside the statement through the participant join and live Team check', () => {
    const { rowsSql, countSql } = buildSearchSql({
      viewerId: 'viewer-1',
      filters: baseFilters,
      conversationInternalId: null,
      senderInternalId: null,
    });

    for (const sql of [rowsSql, countSql]) {
      const text = sqlText(sql);
      expect(text).toContain(
        'JOIN "chat_participant" p ON p."conversationId" = c."id" AND p."userId" = $',
      );
      expect(text).toContain('ch."visibility" <> \'TEAM\'');
      expect(text).toContain('FROM "team_member" tm');
      expect(sqlValues(sql)).toContain('viewer-1');
    }
  });

  it('omits the full-text predicate for a filter-only browse', () => {
    const { rowsSql } = buildSearchSql({
      viewerId: 'viewer-1',
      filters: baseFilters,
      conversationInternalId: null,
      senderInternalId: null,
    });

    expect(sqlText(rowsSql)).not.toContain('websearch_to_tsquery');
    expect(sqlText(rowsSql)).toContain('NULL::float8 AS "relevance"');
  });

  it('adds conversation, sender and date predicates as parameters', () => {
    const from = new Date('2026-01-01T00:00:00.000Z');
    const to = new Date('2026-02-01T00:00:00.000Z');
    const { rowsSql } = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, from, to },
      conversationInternalId: 'conv-internal',
      senderInternalId: 'sender-internal',
    });

    const text = sqlText(rowsSql);
    expect(text).toContain('m."conversationId" = $');
    expect(text).toContain('m."authorId" = $');
    expect(text).toContain('m."createdAt" >= $');
    expect(text).toContain('m."createdAt" <= $');

    const values = sqlValues(rowsSql);
    expect(values).toContain('conv-internal');
    expect(values).toContain('sender-internal');
    expect(values).toContain(from);
    expect(values).toContain(to);
  });

  it('orders by relevance, newest or oldest with a deterministic tie-breaker', () => {
    const relevance = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, text: 'invoice', sort: 'relevance' },
      conversationInternalId: null,
      senderInternalId: null,
    });
    const newest = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, sort: 'newest' },
      conversationInternalId: null,
      senderInternalId: null,
    });
    const oldest = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, sort: 'oldest' },
      conversationInternalId: null,
      senderInternalId: null,
    });

    expect(sqlText(relevance.rowsSql)).toContain(
      'ORDER BY "relevance" DESC, m."createdAt" DESC, m."id" DESC',
    );
    expect(sqlText(newest.rowsSql)).toContain(
      'ORDER BY m."createdAt" DESC, m."id" DESC',
    );
    expect(sqlText(oldest.rowsSql)).toContain(
      'ORDER BY m."createdAt" ASC, m."id" ASC',
    );
  });

  it('counts with the identical authorization predicate', () => {
    const { rowsSql, countSql } = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, text: 'invoice', sort: 'relevance' },
      conversationInternalId: 'conv-internal',
      senderInternalId: null,
    });

    const rowWhere = sqlText(rowsSql).slice(
      sqlText(rowsSql).indexOf('WHERE'),
      sqlText(rowsSql).indexOf('ORDER BY'),
    );
    const countWhere = sqlText(countSql).slice(
      sqlText(countSql).indexOf('WHERE'),
    );

    // Placeholder ordinals differ because the row query binds its projection
    // parameters first; the predicate itself must be identical.
    const normalize = (value: string) => value.replace(/\$\d+/g, '$n').trim();

    expect(normalize(countWhere)).toBe(normalize(rowWhere));
    expect(sqlText(countSql)).toContain('COUNT(*)::int AS "total"');
  });

  it('binds paging values without interpolating them', () => {
    const { rowsSql } = buildSearchSql({
      viewerId: 'viewer-1',
      filters: { ...baseFilters, page: 4, limit: 25, skip: 75 },
      conversationInternalId: null,
      senderInternalId: null,
    });

    expect(sqlValues(rowsSql)).toContain(25);
    expect(sqlValues(rowsSql)).toContain(75);
    expect(sqlText(rowsSql)).toContain('LIMIT $');
    expect(sqlText(rowsSql)).toContain('OFFSET $');
  });
});

describe('CONNECT-B4 search excerpt', () => {
  it('returns a short body collapsed to single spaces', () => {
    expect(buildSearchExcerpt('Hello\n\n  world', 'hello')).toBe('Hello world');
  });

  it('centres a long body on the earliest query term with plain-text ellipses', () => {
    const body = `${'a'.repeat(600)} needle ${'b'.repeat(600)}`;
    const excerpt = buildSearchExcerpt(body, 'needle', 120);

    expect(excerpt).toContain('needle');
    expect(excerpt.startsWith('…')).toBe(true);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(122);
  });

  it('never emits markup even when the body contains markup', () => {
    const body = `<mark>needle</mark> and <script>alert(1)</script>`;
    const excerpt = buildSearchExcerpt(body, 'needle', 40);

    expect(excerpt.startsWith('<mark>')).toBe(true);
    expect(excerpt).not.toContain('</mark>…');
  });

  it('falls back to the head when no term is present', () => {
    const body = `${'z'.repeat(80)} tail`;
    const excerpt = buildSearchExcerpt(body, 'absent', 20);

    expect(excerpt.startsWith('zzzz')).toBe(true);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(22);
  });

  it('extracts terms from quoted and operator-bearing queries', () => {
    expect(extractSearchTerms('"monthly report" OR -invoice')).toEqual([
      'monthly',
      'report',
      'OR',
      'invoice',
    ]);
    expect(extractSearchTerms(null)).toEqual([]);
  });

  it('supports Bengali text', () => {
    expect(extractSearchTerms('মাসিক রিপোর্ট')).toEqual(['মাসিক', 'রিপোর্ট']);
    expect(buildSearchExcerpt('মাসিক রিপোর্ট প্রস্তুত', 'রিপোর্ট')).toBe(
      'মাসিক রিপোর্ট প্রস্তুত',
    );
  });
});

describe('CONNECT-B4 search row shape', () => {
  it('documents a valid SQL row for the mapper contract', () => {
    const row: SearchSqlRow = {
      messagePublicId: '44444444-4444-4444-8444-444444444444',
      sequence: 5n,
      body: 'invoice approved',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      conversationPublicId: '11111111-1111-4111-8111-111111111111',
      conversationType: ChatConversationType.CHANNEL,
      counterpartPublicId: null,
      counterpartName: null,
      counterpartRole: null,
      counterpartStatus: null,
      channelName: 'Pharmacy',
      channelVisibility: ChatChannelVisibility.TEAM,
      channelTeamPublicId: '22222222-2222-4222-8222-222222222222',
      channelTeamName: 'Team A',
      authorPublicId: '33333333-3333-4333-8333-333333333333',
      authorName: 'Member A',
      authorRole: UserRole.MEMBER,
      authorStatus: UserStatus.ACTIVE,
      relevance: 0.0607927,
    };

    expect(row.sequence).toBe(5n);
  });
});
