import { HttpStatus } from '@nestjs/common';
import { APP_ERROR_CODE } from '../../../shared/errors/app-error-code.constant.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import {
  CONNECT_CLIENT_MESSAGE_ID_MAX_LENGTH,
  CONNECT_MESSAGE_MAX_LENGTH,
} from '../connect.constant.js';
import { CONNECT_UUID_PATTERN } from './connect-realtime.constant.js';

/**
 * Strict event payload parsing.
 *
 * Socket payloads are untrusted input exactly like an HTTP body, so each event
 * has a closed whitelist of fields. Unknown keys are rejected rather than
 * ignored: that is what prevents a client from smuggling `userId`, `authorId` or
 * `role` into a handler and hoping a future refactor trusts it.
 */

export interface ConversationRefPayload {
  conversationId: string;
}

export interface SendMessagePayload extends ConversationRefPayload {
  clientMessageId: string;
  body: string;
}

export interface MarkReadPayload extends ConversationRefPayload {
  sequence: string;
}

const CONVERSATION_FIELDS = new Set(['conversationId']);
const SEND_MESSAGE_FIELDS = new Set([
  'conversationId',
  'clientMessageId',
  'body',
]);
const MARK_READ_FIELDS = new Set(['conversationId', 'sequence']);

export function parseConversationRef(payload: unknown): ConversationRefPayload {
  const record = asRecord(payload, CONVERSATION_FIELDS);

  return { conversationId: readConversationId(record) };
}

export function parseSendMessage(payload: unknown): SendMessagePayload {
  const record = asRecord(payload, SEND_MESSAGE_FIELDS);

  return {
    conversationId: readConversationId(record),
    clientMessageId: readBoundedString(
      record.clientMessageId,
      'clientMessageId',
      CONNECT_CLIENT_MESSAGE_ID_MAX_LENGTH,
    ),
    body: readBoundedString(record.body, 'body', CONNECT_MESSAGE_MAX_LENGTH),
  };
}

export function parseMarkRead(payload: unknown): MarkReadPayload {
  const record = asRecord(payload, MARK_READ_FIELDS);
  const sequence = record.sequence;

  if (typeof sequence !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(sequence)) {
    throw invalid('sequence must be a non-negative decimal sequence.');
  }

  return {
    conversationId: readConversationId(record),
    sequence,
  };
}

/** Events that carry no input at all reject every supplied field. */
export function parseEmptyPayload(payload: unknown): void {
  if (payload === undefined || payload === null) {
    return;
  }

  asRecord(payload, new Set<string>());
}

function asRecord(
  payload: unknown,
  allowedFields: ReadonlySet<string>,
): Record<string, unknown> {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw invalid('The event payload must be an object.');
  }

  const record = payload as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!allowedFields.has(key)) {
      throw invalid(`Unknown payload field: ${key}.`);
    }
  }

  return record;
}

function readConversationId(record: Record<string, unknown>): string {
  const value = record.conversationId;

  if (typeof value !== 'string' || !CONNECT_UUID_PATTERN.test(value.trim())) {
    throw invalid('conversationId must be a public conversation UUID.');
  }

  return value.trim();
}

function readBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw invalid(`${field} must be a string.`);
  }

  const trimmed = value.trim();

  if (trimmed.length < 1 || trimmed.length > maxLength) {
    throw invalid(`${field} must be between 1 and ${maxLength} characters.`);
  }

  return trimmed;
}

function invalid(message: string): AppException {
  return new AppException(
    HttpStatus.BAD_REQUEST,
    APP_ERROR_CODE.VALIDATION_ERROR,
    message,
  );
}
