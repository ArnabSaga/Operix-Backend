import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type {
  ChatChannelVisibility,
  ChatConversationType,
  UserRole,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import {
  CONNECT_ERROR_CODE,
  CONNECT_SEARCH_DEFAULT_PAGE_SIZE,
  CONNECT_SEARCH_EXCERPT_LENGTH,
  CONNECT_SEARCH_MAX_PAGE_SIZE,
} from './connect.constant.js';
import type { ChatSearchSort } from './connect.interface.js';

/**
 * CONNECT-B4 message-search query construction.
 *
 * Everything here is pure so the authorization predicate, the parameterization
 * and the excerpt rules can be unit tested without a database. The SQL text is
 * assembled only from constant fragments; every caller value is bound as a
 * parameter, so a query or date string can never become SQL.
 */

export interface SearchFiltersInput {
  q?: string;
  from?: string;
  to?: string;
  sort?: ChatSearchSort;
  page?: number;
  limit?: number;
}

export interface NormalizedSearchFilters {
  /** Trimmed query text, or `null` when the request is a filter-only browse. */
  text: string | null;
  from: Date | null;
  to: Date | null;
  sort: ChatSearchSort;
  page: number;
  limit: number;
  skip: number;
}

export interface SearchSqlRow {
  messagePublicId: string;
  sequence: bigint;
  body: string;
  createdAt: Date;
  conversationPublicId: string;
  conversationType: ChatConversationType;
  counterpartPublicId: string | null;
  counterpartName: string | null;
  counterpartRole: UserRole | null;
  counterpartStatus: UserStatus | null;
  channelName: string | null;
  channelVisibility: ChatChannelVisibility | null;
  channelTeamPublicId: string | null;
  channelTeamName: string | null;
  authorPublicId: string;
  authorName: string;
  authorRole: UserRole;
  authorStatus: UserStatus;
  relevance: number | null;
}

export interface SearchSqlInput {
  viewerId: string;
  filters: NormalizedSearchFilters;
  /** Resolved after the caller has proven read access to the conversation. */
  conversationInternalId: string | null;
  /** Resolved from a public sender UUID; `null` means "any author". */
  senderInternalId: string | null;
}

/**
 * Normalizes the validated DTO into absolute, bounded values.
 *
 * `sort` defaults to relevance only when there is text to rank; a filter-only
 * browse falls back to newest-first because a `0` relevance for every row would
 * be meaningless. An explicit `relevance` sort without text degrades to newest
 * for the same reason.
 */
export function normalizeSearchFilters(
  input: SearchFiltersInput,
): NormalizedSearchFilters {
  const text = input.q?.trim() ? input.q.trim() : null;
  const from = parseBound(input.from, 'from');
  const to = parseBound(input.to, 'to');

  if (from && to && from.getTime() > to.getTime()) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      CONNECT_ERROR_CODE.SEARCH_RANGE_INVALID,
      'from must not be later than to.',
    );
  }

  const page =
    input.page === undefined || input.page <= 0 ? 1 : Math.trunc(input.page);
  const rawLimit =
    input.limit === undefined || input.limit <= 0
      ? CONNECT_SEARCH_DEFAULT_PAGE_SIZE
      : Math.trunc(input.limit);
  const limit = Math.min(rawLimit, CONNECT_SEARCH_MAX_PAGE_SIZE);

  const requestedSort = input.sort;
  const sort: ChatSearchSort =
    requestedSort === 'oldest'
      ? 'oldest'
      : requestedSort === 'newest'
        ? 'newest'
        : text
          ? 'relevance'
          : 'newest';

  return {
    text,
    from,
    to,
    sort,
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

/**
 * Builds the parameterized row and count statements.
 *
 * Authorization is a predicate inside the same statement as the full-text
 * match, so an unauthorized message is never a candidate and never influences
 * `total`. The participant join is the read grant; a TEAM channel additionally
 * requires *live* Team membership or Team administration, which is what revokes
 * access after a transfer even though the participant row survives.
 */
export function buildSearchSql(input: SearchSqlInput): {
  rowsSql: Prisma.Sql;
  countSql: Prisma.Sql;
} {
  const { viewerId, filters } = input;
  const conditions: Prisma.Sql[] = [
    Prisma.sql`p."userId" = ${viewerId}`,
    Prisma.sql`(
      c."type" <> 'CHANNEL'
      OR ch."conversationId" IS NULL
      OR ch."visibility" <> 'TEAM'
      OR EXISTS (
        SELECT 1
        FROM "team" t
        WHERE t."id" = ch."teamId"
          AND (
            t."adminId" = ${viewerId}
            OR EXISTS (
              SELECT 1
              FROM "team_member" tm
              WHERE tm."teamId" = t."id" AND tm."memberId" = ${viewerId}
            )
          )
      )
    )`,
  ];

  if (filters.text !== null) {
    // Must stay textually identical to the CONNECT-B1 GIN expression so the
    // planner can use `chat_message_body_fts_idx`.
    conditions.push(
      Prisma.sql`to_tsvector('simple', m."body") @@ websearch_to_tsquery('simple', ${filters.text})`,
    );
  }

  if (input.conversationInternalId !== null) {
    conditions.push(
      Prisma.sql`m."conversationId" = ${input.conversationInternalId}`,
    );
  }

  if (input.senderInternalId !== null) {
    conditions.push(Prisma.sql`m."authorId" = ${input.senderInternalId}`);
  }

  if (filters.from !== null) {
    conditions.push(Prisma.sql`m."createdAt" >= ${filters.from}`);
  }

  if (filters.to !== null) {
    conditions.push(Prisma.sql`m."createdAt" <= ${filters.to}`);
  }

  const source = Prisma.sql`
    FROM "chat_message" m
    JOIN "chat_conversation" c ON c."id" = m."conversationId"
    JOIN "chat_participant" p ON p."conversationId" = c."id" AND p."userId" = ${viewerId}
    JOIN "user" u ON u."id" = m."authorId"
    LEFT JOIN "chat_channel" ch ON ch."conversationId" = c."id"
    LEFT JOIN "team" tm ON tm."id" = ch."teamId"
    LEFT JOIN "user" d1 ON d1."id" = c."directUserOneId"
    LEFT JOIN "user" d2 ON d2."id" = c."directUserTwoId"
    WHERE ${joinAnd(conditions)}
  `;

  const relevance = Prisma.sql`ts_rank(
      to_tsvector('simple', m."body"),
      websearch_to_tsquery('simple', ${filters.text})
    )::float8`;

  const rowsSql = Prisma.sql`
    SELECT
      m."public_id" AS "messagePublicId",
      m."sequence" AS "sequence",
      m."body" AS "body",
      m."createdAt" AS "createdAt",
      c."public_id" AS "conversationPublicId",
      c."type" AS "conversationType",
      CASE WHEN c."directUserOneId" = ${viewerId} THEN d2."public_id" ELSE d1."public_id" END AS "counterpartPublicId",
      CASE WHEN c."directUserOneId" = ${viewerId} THEN d2."name" ELSE d1."name" END AS "counterpartName",
      CASE WHEN c."directUserOneId" = ${viewerId} THEN d2."role" ELSE d1."role" END AS "counterpartRole",
      CASE WHEN c."directUserOneId" = ${viewerId} THEN d2."status" ELSE d1."status" END AS "counterpartStatus",
      ch."name" AS "channelName",
      ch."visibility" AS "channelVisibility",
      tm."public_id" AS "channelTeamPublicId",
      tm."name" AS "channelTeamName",
      u."public_id" AS "authorPublicId",
      u."name" AS "authorName",
      u."role" AS "authorRole",
      u."status" AS "authorStatus",
      ${
        filters.text !== null
          ? Prisma.sql`${relevance} AS "relevance"`
          : Prisma.sql`NULL::float8 AS "relevance"`
      }
    ${source}
    ORDER BY ${orderBy(filters.sort)}
    LIMIT ${filters.limit} OFFSET ${filters.skip}
  `;

  const countSql = Prisma.sql`
    SELECT COUNT(*)::int AS "total"
    ${source}
  `;

  return { rowsSql, countSql };
}

/**
 * Case-insensitive, whitespace-collapsed plain-text excerpt.
 *
 * The output is always text, never markup: the client renders it as a React
 * text node, so a database-authored `<mark>` fragment is deliberately not used.
 * The window is centred on the earliest query term and padded with an ellipsis
 * so a hit inside a long message is visible.
 */
export function buildSearchExcerpt(
  body: string,
  text: string | null,
  maxLength: number = CONNECT_SEARCH_EXCERPT_LENGTH,
): string {
  const collapsed = body.replace(/\s+/gu, ' ').trim();

  if (collapsed.length <= maxLength) {
    return collapsed;
  }

  const haystack = collapsed.toLowerCase();
  let hit = -1;

  for (const term of extractSearchTerms(text)) {
    const index = haystack.indexOf(term.toLowerCase());
    if (index !== -1 && (hit === -1 || index < hit)) {
      hit = index;
    }
  }

  const rawStart =
    hit === -1 ? 0 : Math.max(0, hit - Math.floor(maxLength / 3));
  const start = Math.min(
    avoidSplitSurrogate(collapsed, rawStart),
    collapsed.length - maxLength,
  );
  const end = Math.min(collapsed.length, start + maxLength);

  const slice = collapsed.slice(start, end);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < collapsed.length ? '…' : '';

  return `${prefix}${slice}${suffix}`;
}

/** Query terms used only for excerpt centring, never for ranking. */
export function extractSearchTerms(text: string | null): string[] {
  if (!text) {
    return [];
  }

  // `\p{M}` is required alongside `\p{L}`: Bengali (and other Indic scripts)
  // attach vowel signs and conjuncts as combining marks, so a letters-only
  // class would split "মাসিক" into fragments.
  return text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function orderBy(sort: ChatSearchSort): Prisma.Sql {
  if (sort === 'oldest') {
    return Prisma.sql`m."createdAt" ASC, m."id" ASC`;
  }

  if (sort === 'newest') {
    return Prisma.sql`m."createdAt" DESC, m."id" DESC`;
  }

  return Prisma.sql`"relevance" DESC, m."createdAt" DESC, m."id" DESC`;
}

function joinAnd(conditions: readonly Prisma.Sql[]): Prisma.Sql {
  return conditions.reduce<Prisma.Sql>(
    (accumulator, condition, index) =>
      index === 0 ? condition : Prisma.sql`${accumulator} AND ${condition}`,
    Prisma.empty,
  );
}

function parseBound(value: string | undefined, label: string): Date | null {
  if (value === undefined || value.trim().length === 0) {
    return null;
  }

  const parsed = new Date(normalizeIsoInstant(value.trim()));

  if (Number.isNaN(parsed.getTime())) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      APP_ERROR_CODE.VALIDATION_ERROR,
      `${label} must be a valid ISO 8601 instant.`,
    );
  }

  return parsed;
}

/**
 * Makes a timezone-less bound deterministic: it is interpreted as UTC rather
 * than the server's local zone, so the same request behaves identically on every
 * deployment host.
 */
function normalizeIsoInstant(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return `${value}T00:00:00.000Z`;
  }

  if (/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(value)) {
    return value;
  }

  return `${value}Z`;
}

/** Avoids cutting a surrogate pair in half at the window start. */
function avoidSplitSurrogate(value: string, index: number): number {
  if (index <= 0 || index >= value.length) {
    return Math.max(0, index);
  }

  const code = value.charCodeAt(index);

  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
}
