import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { APP_ERROR_CODE } from '../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../shared/errors/app.exception.js';
import type { ConnectDb } from './chat-access.service.js';

/**
 * Corrected unread calculation (CONNECT-B2 section 8).
 *
 * The information document's `sequenceCounter - lastReadSequence` is wrong: it
 * counts the reader's own messages and any record the reader is not eligible to
 * treat as unread. Unread is therefore "messages beyond the read position whose
 * author is someone else", computed in one grouped query for a whole page of
 * conversations so a list request is never N+1.
 *
 * No soft-deleted rows exist in CONNECT-B1, so no deletion filter is needed yet.
 * If deletion is introduced later, this query is the single place to extend.
 */
export async function countUnreadByConversation(
  db: ConnectDb,
  viewerId: string,
  conversationIds: readonly string[],
): Promise<Map<string, number>> {
  if (conversationIds.length === 0) {
    return new Map();
  }

  const rows = await db.$queryRaw<{ conversationId: string; unread: number }[]>(
    Prisma.sql`
      SELECT m."conversationId" AS "conversationId", COUNT(*)::int AS "unread"
      FROM "chat_message" m
      LEFT JOIN "chat_read_position" rp
        ON rp."conversationId" = m."conversationId" AND rp."userId" = ${viewerId}
      WHERE m."conversationId" IN (${Prisma.join(conversationIds)})
        AND m."authorId" <> ${viewerId}
        AND m."sequence" > COALESCE(rp."lastReadSequence", 0)
      GROUP BY m."conversationId"
    `,
  );

  return new Map(rows.map((row) => [row.conversationId, Number(row.unread)]));
}

export async function countUnreadForConversation(
  db: ConnectDb,
  viewerId: string,
  conversationId: string,
): Promise<number> {
  const counts = await countUnreadByConversation(db, viewerId, [
    conversationId,
  ]);
  return counts.get(conversationId) ?? 0;
}

export function parseSequenceCursor(value: string, label: string): bigint {
  if (!/^\d{1,19}$/.test(value)) {
    throw new AppException(
      HttpStatus.BAD_REQUEST,
      APP_ERROR_CODE.VALIDATION_ERROR,
      `${label} must be a non-negative decimal sequence.`,
    );
  }

  return BigInt(value);
}

export function sequenceToString(
  value: bigint | number | null | undefined,
): string {
  if (value === null || value === undefined) {
    return '0';
  }

  return value.toString();
}
