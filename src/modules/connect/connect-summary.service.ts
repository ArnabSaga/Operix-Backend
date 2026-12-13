import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  ChatConversationType,
  UserStatus,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  AI_MAX_ATTEMPTS,
  AI_MIN_RETRY_BUDGET_MS,
} from '../../shared/ai/ai.constant.js';
import { AiService } from '../../shared/ai/ai.service.js';
import type { OperixViewer } from '../../shared/auth/viewer.interface.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import {
  ChatAccessService,
  type ReadableConversation,
} from './chat-access.service.js';
import { CONNECT_ERROR_CODE } from './connect.constant.js';
import {
  CONNECT_SUMMARY_ADVISORY_LIMITATION,
  CONNECT_SUMMARY_CHARACTER_LIMIT_LIMITATION,
  CONNECT_SUMMARY_CUSTOM_MAX_WINDOW_DAYS,
  CONNECT_SUMMARY_CUSTOM_MAX_WINDOW_MS,
  CONNECT_SUMMARY_EMPTY_LIMITATION,
  CONNECT_SUMMARY_JSON_SCHEMA,
  CONNECT_SUMMARY_LAST_50_LIMITATION,
  CONNECT_SUMMARY_LAST_MESSAGES,
  CONNECT_SUMMARY_LIMITATIONS_MAX_ITEMS,
  CONNECT_SUMMARY_MAX_CHARACTERS,
  CONNECT_SUMMARY_MAX_MESSAGES,
  CONNECT_SUMMARY_MAX_OUTPUT_TOKENS,
  CONNECT_SUMMARY_MESSAGE_LIMIT_LIMITATION,
  CONNECT_SUMMARY_NO_MUTATION_LIMITATION,
  CONNECT_SUMMARY_RANGE,
  CONNECT_SUMMARY_RANGES,
  CONNECT_SUMMARY_SYSTEM_INSTRUCTION,
  CONNECT_SUMMARY_TEMPERATURE,
  type ConnectSummaryRange,
} from './connect-summary.constant.js';
import { ConnectSummaryCooldown } from './connect-summary-cooldown.js';
import type {
  ConnectSummaryAnalysis,
  ConnectSummaryValidationFailureReason,
  SelectedSummaryMessage,
  SummaryMessageSelection,
} from './connect-summary.interface.js';
import { buildConnectSummaryUserPrompt } from './connect-summary.prompt.js';
import { parseConnectSummary } from './connect-summary.validator.js';
import type { ChatSummaryResponse } from './connect.interface.js';
import type { SummarizeConversationDto } from './dto/summarize-conversation.dto.js';

const summaryMessageSelect = {
  sequence: true,
  body: true,
  createdAt: true,
  author: { select: { name: true } },
} satisfies Prisma.ChatMessageSelect;

type SummaryMessageRow = Prisma.ChatMessageGetPayload<{
  select: typeof summaryMessageSelect;
}>;

const ISO_WITH_ZONE_PATTERN = /(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * CONNECT-AI1 — advisory conversation summaries.
 *
 * Authorization is the CONNECT-B2 read gate, not a post-filter: the caller must
 * hold a participant row and, for a TEAM channel, still pass the live Team
 * check before a single message body is read. The gate is re-run after
 * generation, so a Team transfer or membership revocation during a slow model
 * call fails closed before the summary is released.
 *
 * The service performs no writes, opens no transaction and creates no summary,
 * Task, Notification, Activity or real-time event. A provider failure therefore
 * cannot affect messaging records.
 */
@Injectable()
export class ConnectSummaryService {
  private readonly logger = new Logger(ConnectSummaryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly aiService: AiService,
    private readonly cooldown: ConnectSummaryCooldown,
  ) {}

  async summarizeConversation(
    viewer: OperixViewer,
    conversationPublicId: string,
    dto: SummarizeConversationDto,
  ): Promise<ChatSummaryResponse> {
    const range = this.resolveRange(dto);
    const customWindow =
      range === CONNECT_SUMMARY_RANGE.CUSTOM
        ? this.resolveCustomWindow(dto)
        : null;

    // Authorization before data retrieval. Account status is re-read from the
    // database so a suspended caller cannot use a stale session object.
    await this.assertViewerActive(viewer);
    const conversation = await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );

    this.aiService.assertEnabled();

    const selection = await this.selectMessages(
      viewer,
      conversation,
      range,
      customWindow,
    );

    if (selection.messages.length === 0) {
      return this.emptyResponse(conversationPublicId, selection);
    }

    // The cooldown is consumed only by a request that will actually call the
    // provider; an empty range is free.
    this.cooldown.assertAllowed(viewer.userId, conversationPublicId);

    const startedAt = Date.now();
    const userPrompt = buildConnectSummaryUserPrompt({
      conversationType: conversation.type,
      title: this.resolveTitle(conversation),
      range,
      messages: selection.messages,
    });

    const allowedSequences = new Set(
      selection.messages.map((message) => message.sequence.toString()),
    );
    const timeoutMs = this.aiService.getTimeoutMs();
    const deadline = Date.now() + timeoutMs;
    const signal = AbortSignal.timeout(timeoutMs);

    let attempts = 0;
    let lastReason: ConnectSummaryValidationFailureReason | 'unknown' =
      'unknown';

    while (attempts < AI_MAX_ATTEMPTS) {
      if (signal.aborted) {
        throw this.timedOut();
      }

      const remainingMs = deadline - Date.now();

      if (remainingMs <= 0) {
        throw this.timedOut();
      }

      // A retry is only worth starting when enough budget remains to finish it.
      if (attempts > 0 && remainingMs < AI_MIN_RETRY_BUDGET_MS) {
        break;
      }

      attempts += 1;

      // Provider failures surface as AppException and are never retried here.
      const generated = await this.aiService.generate({
        systemInstruction: CONNECT_SUMMARY_SYSTEM_INSTRUCTION,
        userPrompt,
        responseJsonSchema: CONNECT_SUMMARY_JSON_SCHEMA,
        temperature: CONNECT_SUMMARY_TEMPERATURE,
        maxOutputTokens: CONNECT_SUMMARY_MAX_OUTPUT_TOKENS,
        signal,
        timeoutMs: remainingMs,
      });

      const parsed = parseConnectSummary(generated.text, allowedSequences);

      if (parsed.ok) {
        // Access may have changed while the model was generating. Re-running
        // both the account check and the read gate keeps a revoked participant
        // from receiving the summary.
        await this.recheckAccess(viewer, conversationPublicId);

        const latencyMs = Date.now() - startedAt;

        this.logger.log(
          JSON.stringify({
            event: 'connect_summary_succeeded',
            feature: 'CONNECT_SUMMARY',
            viewerRole: viewer.role,
            conversationType: conversation.type,
            range,
            messageCount: selection.messages.length,
            truncated: this.isTruncated(selection),
            attempts,
            latencyMs,
            outcome: 'success',
          }),
        );

        return this.successResponse(
          conversationPublicId,
          selection,
          parsed.analysis,
          generated.model,
          attempts,
          latencyMs,
        );
      }

      lastReason = parsed.reason;

      this.logger.warn(
        JSON.stringify({
          event: 'connect_summary_invalid',
          feature: 'CONNECT_SUMMARY',
          viewerRole: viewer.role,
          conversationType: conversation.type,
          range,
          attempt: attempts,
          reason: parsed.reason,
          remainingMs: deadline - Date.now(),
          outcome: 'invalid_output',
        }),
      );
    }

    this.logger.warn(
      JSON.stringify({
        event: 'connect_summary_rejected',
        feature: 'CONNECT_SUMMARY',
        viewerRole: viewer.role,
        conversationType: conversation.type,
        range,
        attempts,
        reason: lastReason,
        outcome: 'rejected',
      }),
    );

    throw new AppException(
      HttpStatus.BAD_GATEWAY,
      APP_ERROR_CODE.AI_RESPONSE_INVALID,
      'The AI response could not be used. Please try again.',
    );
  }

  private async selectMessages(
    viewer: OperixViewer,
    conversation: ReadableConversation,
    range: ConnectSummaryRange,
    customWindow: { from: Date; to: Date } | null,
  ): Promise<SummaryMessageSelection> {
    const where: Prisma.ChatMessageWhereInput = {
      conversationId: conversation.id,
    };

    let limit = CONNECT_SUMMARY_MAX_MESSAGES;
    let window: SummaryMessageSelection['window'] = { from: null, to: null };

    if (range === CONNECT_SUMMARY_RANGE.LAST_50) {
      limit = CONNECT_SUMMARY_LAST_MESSAGES;
    } else if (range === CONNECT_SUMMARY_RANGE.UNREAD) {
      const position = await this.prisma.chatReadPosition.findUnique({
        where: {
          conversationId_userId: {
            conversationId: conversation.id,
            userId: viewer.userId,
          },
        },
        select: { lastReadSequence: true },
      });

      // A future, negative or corrupt cursor is never authoritative. Clamping
      // it to the committed counter or zero yields an empty or full unread
      // window from a valid state instead of letting a bad row select messages
      // the viewer never received.
      const requested = position?.lastReadSequence ?? 0n;
      const normalized = requested < 0n ? 0n : requested;
      const lastRead =
        normalized > conversation.sequenceCounter
          ? conversation.sequenceCounter
          : normalized;

      where.sequence = { gt: lastRead };
      // Matches the CONNECT-B2 unread contract: the viewer's own messages are
      // never "unread" to the viewer.
      where.authorId = { not: viewer.userId };
    } else if (range === CONNECT_SUMMARY_RANGE.TODAY) {
      const now = new Date();
      const from = startOfUtcDay(now);

      where.createdAt = { gte: from, lte: now };
      window = { from: from.toISOString(), to: now.toISOString() };
    } else {
      if (customWindow === null) {
        throw this.rangeInvalid('A custom range requires from and to.');
      }

      where.createdAt = { gte: customWindow.from, lte: customWindow.to };
      window = {
        from: customWindow.from.toISOString(),
        to: customWindow.to.toISOString(),
      };
    }

    // Newest-first selection keeps the truncation strategy deterministic: when
    // a range exceeds the input limit, the most recent messages win, then the
    // final input is restored to chronological order.
    const rows = await this.prisma.chatMessage.findMany({
      where,
      select: summaryMessageSelect,
      orderBy: { sequence: 'desc' },
      take: limit + 1,
    });

    const exceeded = rows.length > limit;
    const messages = rows.slice(0, limit).reverse();

    let characters = 0;
    for (const message of messages) {
      characters += message.body.length;
    }

    let characterLimited = false;

    // Always keep at least one message; a single body is bounded well below the
    // character cap by the Connect message limit.
    while (characters > CONNECT_SUMMARY_MAX_CHARACTERS && messages.length > 1) {
      const removed = messages.shift();

      if (removed === undefined) {
        break;
      }

      characters -= removed.body.length;
      characterLimited = true;
    }

    return {
      range,
      messages: messages.map(toSelectedMessage),
      window,
      latestLimitExceeded: exceeded && range === CONNECT_SUMMARY_RANGE.LAST_50,
      countLimited: exceeded && range !== CONNECT_SUMMARY_RANGE.LAST_50,
      characterLimited,
    };
  }

  private emptyResponse(
    conversationPublicId: string,
    selection: SummaryMessageSelection,
  ): ChatSummaryResponse {
    return {
      conversationId: conversationPublicId,
      range: selection.range,
      isEmpty: true,
      window: selection.window,
      messages: {
        count: 0,
        truncated: false,
        firstSequence: null,
        lastSequence: null,
        firstMessageAt: null,
        lastMessageAt: null,
        limits: summaryLimits(),
      },
      summary: null,
      highlights: [],
      actionItems: [],
      limitations: [
        CONNECT_SUMMARY_ADVISORY_LIMITATION,
        CONNECT_SUMMARY_NO_MUTATION_LIMITATION,
        CONNECT_SUMMARY_EMPTY_LIMITATION,
      ],
      meta: {
        provider: null,
        model: null,
        attempts: 0,
        latencyMs: 0,
      },
    };
  }

  private successResponse(
    conversationPublicId: string,
    selection: SummaryMessageSelection,
    analysis: ConnectSummaryAnalysis,
    model: string,
    attempts: number,
    latencyMs: number,
  ): ChatSummaryResponse {
    const first = selection.messages[0];
    const last = selection.messages[selection.messages.length - 1];

    return {
      conversationId: conversationPublicId,
      range: selection.range,
      isEmpty: false,
      window: selection.window,
      messages: {
        count: selection.messages.length,
        truncated: this.isTruncated(selection),
        firstSequence: first?.sequence.toString() ?? null,
        lastSequence: last?.sequence.toString() ?? null,
        firstMessageAt: first?.createdAt.toISOString() ?? null,
        lastMessageAt: last?.createdAt.toISOString() ?? null,
        limits: summaryLimits(),
      },
      summary: analysis.summary,
      highlights: analysis.highlights,
      actionItems: analysis.actionItems,
      limitations: this.mergeLimitations(selection, analysis.limitations),
      meta: {
        provider: this.aiService.getProviderName(),
        model,
        attempts,
        latencyMs,
      },
    };
  }

  private mergeLimitations(
    selection: SummaryMessageSelection,
    modelLimitations: readonly string[],
  ): string[] {
    const server: string[] = [
      CONNECT_SUMMARY_ADVISORY_LIMITATION,
      CONNECT_SUMMARY_NO_MUTATION_LIMITATION,
    ];

    if (selection.latestLimitExceeded) {
      server.push(CONNECT_SUMMARY_LAST_50_LIMITATION);
    }

    if (selection.countLimited) {
      server.push(CONNECT_SUMMARY_MESSAGE_LIMIT_LIMITATION);
    }

    if (selection.characterLimited) {
      server.push(CONNECT_SUMMARY_CHARACTER_LIMIT_LIMITATION);
    }

    return [...new Set([...server, ...modelLimitations])].slice(
      0,
      CONNECT_SUMMARY_LIMITATIONS_MAX_ITEMS,
    );
  }

  private isTruncated(selection: SummaryMessageSelection): boolean {
    return (
      selection.latestLimitExceeded ||
      selection.countLimited ||
      selection.characterLimited
    );
  }

  private resolveRange(dto: SummarizeConversationDto): ConnectSummaryRange {
    const range = dto.range ?? CONNECT_SUMMARY_RANGE.LAST_50;

    if (!CONNECT_SUMMARY_RANGES.includes(range)) {
      throw this.rangeInvalid('Unsupported summary range.');
    }

    if (
      range !== CONNECT_SUMMARY_RANGE.CUSTOM &&
      (dto.from !== undefined || dto.to !== undefined)
    ) {
      throw this.rangeInvalid('from and to are only valid for a CUSTOM range.');
    }

    return range;
  }

  /**
   * Custom bounds are absolute instants. Both are inclusive, the end must not
   * precede the start, and the span is capped so one request cannot pull an
   * arbitrarily large history. A value without an explicit offset is rejected
   * rather than interpreted in the host's local timezone.
   */
  private resolveCustomWindow(dto: SummarizeConversationDto): {
    from: Date;
    to: Date;
  } {
    if (dto.from === undefined || dto.to === undefined) {
      throw this.rangeInvalid('A custom range requires from and to.');
    }

    const from = this.parseInstant(dto.from, 'from');
    const to = this.parseInstant(dto.to, 'to');

    if (from.getTime() > to.getTime()) {
      throw this.rangeInvalid('from must not be after to.');
    }

    if (to.getTime() - from.getTime() > CONNECT_SUMMARY_CUSTOM_MAX_WINDOW_MS) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        CONNECT_ERROR_CODE.SUMMARY_WINDOW_TOO_LARGE,
        `A custom summary range cannot exceed ${CONNECT_SUMMARY_CUSTOM_MAX_WINDOW_DAYS} days.`,
      );
    }

    return { from, to };
  }

  private parseInstant(value: string, label: string): Date {
    if (!ISO_WITH_ZONE_PATTERN.test(value)) {
      throw this.rangeInvalid(`${label} must include a UTC offset or Z.`);
    }

    const instant = new Date(value);

    if (Number.isNaN(instant.getTime())) {
      throw this.rangeInvalid(`${label} must be a valid ISO 8601 instant.`);
    }

    return instant;
  }

  private resolveTitle(conversation: ReadableConversation): string {
    if (conversation.type === ChatConversationType.CHANNEL) {
      return conversation.channel?.name ?? 'Channel';
    }

    // The participant names already travel with each message, so the DM title
    // does not need a second lookup or the other user's internal identity.
    return 'Direct message';
  }

  private async assertViewerActive(viewer: OperixViewer): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: viewer.userId },
      select: { status: true },
    });

    if (!user) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        APP_ERROR_CODE.AUTH_REQUIRED,
        'Authentication required.',
      );
    }

    if (user.status === UserStatus.ACTIVE) {
      return;
    }

    if (user.status === UserStatus.INACTIVE) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        APP_ERROR_CODE.ACCOUNT_INACTIVE,
        'This account is inactive.',
      );
    }

    throw new AppException(
      HttpStatus.FORBIDDEN,
      APP_ERROR_CODE.ACCOUNT_SUSPENDED,
      'This account is suspended.',
    );
  }

  private async recheckAccess(
    viewer: OperixViewer,
    conversationPublicId: string,
  ): Promise<void> {
    await this.assertViewerActive(viewer);
    await this.access.loadReadableConversation(
      this.prisma,
      viewer,
      conversationPublicId,
    );
  }

  private rangeInvalid(message: string): AppException {
    return new AppException(
      HttpStatus.BAD_REQUEST,
      CONNECT_ERROR_CODE.SUMMARY_RANGE_INVALID,
      message,
    );
  }

  private timedOut(): AppException {
    return new AppException(
      HttpStatus.SERVICE_UNAVAILABLE,
      APP_ERROR_CODE.AI_TIMEOUT,
      'AI request timed out.',
    );
  }
}

function toSelectedMessage(row: SummaryMessageRow): SelectedSummaryMessage {
  return {
    sequence: row.sequence,
    body: row.body,
    createdAt: row.createdAt,
    authorName: row.author.name,
  };
}

function summaryLimits(): ChatSummaryResponse['messages']['limits'] {
  return {
    maxMessages: CONNECT_SUMMARY_MAX_MESSAGES,
    maxCharacters: CONNECT_SUMMARY_MAX_CHARACTERS,
  };
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}
