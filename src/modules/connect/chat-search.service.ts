import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { createPaginationMeta } from '../../shared/pagination/pagination.helper.js';
import { ChatAccessService } from './chat-access.service.js';
import type { ChatSearchResponse } from './connect.interface.js';
import { mapSearchResult } from './connect.mapper.js';
import {
  buildSearchSql,
  normalizeSearchFilters,
  type NormalizedSearchFilters,
  type SearchSqlRow,
} from './connect-search.query.js';
import type { SearchMessagesQueryDto } from './dto/search-messages-query.dto.js';

/**
 * CONNECT-B4 authorized message search.
 *
 * Authorization is not a post-filter: the read grant is a join predicate in the
 * same statement as the full-text match, so an inaccessible message is never a
 * candidate and cannot influence a snippet, a count or a ranking. The only
 * application-side authorization step is the conversation filter, which reuses
 * the exact CONNECT-B2 gate so an inaccessible conversation id keeps the
 * privacy-safe `404 CONNECT_CONVERSATION_NOT_FOUND` contract instead of
 * silently returning an empty page that would confirm the id exists.
 *
 * `simple` is the PostgreSQL text-search configuration chosen in CONNECT-B1.
 * It tokenizes without stemming or stop words, which suits mixed
 * English/Bengali content but means no fuzzy, prefix or typo-tolerant matching.
 */
@Injectable()
export class ChatSearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
  ) {}

  async searchMessages(
    viewer: OperixViewer,
    query: SearchMessagesQueryDto,
  ): Promise<ChatSearchResponse> {
    const filters = normalizeSearchFilters(query);

    let conversationInternalId: string | null = null;

    if (query.conversationId !== undefined) {
      // Same gate as every other Connect read. A conversation the viewer cannot
      // read is indistinguishable from one that does not exist.
      const conversation = await this.access.loadReadableConversation(
        this.prisma,
        viewer,
        query.conversationId,
      );
      conversationInternalId = conversation.id;
    }

    let senderInternalId: string | null = null;

    if (query.senderId !== undefined) {
      const sender = await this.prisma.user.findUnique({
        where: { publicId: query.senderId },
        select: { id: true },
      });

      // An unknown sender is an empty result, not a 404: distinguishing the two
      // would turn this endpoint into an account-existence oracle.
      if (!sender) {
        return emptyResponse(filters);
      }

      senderInternalId = sender.id;
    }

    const { rowsSql, countSql } = buildSearchSql({
      viewerId: viewer.userId,
      filters,
      conversationInternalId,
      senderInternalId,
    });

    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<SearchSqlRow[]>(rowsSql),
      this.prisma.$queryRaw<{ total: number }[]>(countSql),
    ]);

    return {
      data: rows.map((row) => mapSearchResult(row, filters.text)),
      meta: {
        ...createPaginationMeta({
          page: filters.page,
          limit: filters.limit,
          total: totals[0]?.total ?? 0,
        }),
        sort: filters.sort,
        query: filters.text,
      },
    };
  }
}

function emptyResponse(filters: NormalizedSearchFilters): ChatSearchResponse {
  return {
    data: [],
    meta: {
      ...createPaginationMeta({
        page: filters.page,
        limit: filters.limit,
        total: 0,
      }),
      sort: filters.sort,
      query: filters.text,
    },
  };
}
