import { HttpStatus } from '@nestjs/common';
import { APP_ERROR_CODE } from '../../../../src/shared/errors/app-error-code.constant';
import {
  parseConversationRef,
  parseEmptyPayload,
  parseMarkRead,
  parseSendMessage,
} from '../../../../src/modules/connect/realtime/connect-ws-payload';

const conversationId = '11111111-1111-4111-8111-111111111111';

function expectValidationError(action: () => unknown): void {
  try {
    action();
    throw new Error('Expected a validation failure.');
  } catch (error) {
    const exception = error as {
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    expect(exception.getStatus?.()).toBe(HttpStatus.BAD_REQUEST);
    expect(exception.getResponse?.()).toMatchObject({
      code: APP_ERROR_CODE.VALIDATION_ERROR,
    });
  }
}

describe('connect WebSocket payload parsing', () => {
  it('accepts a well-formed subscribe payload', () => {
    expect(parseConversationRef({ conversationId })).toEqual({
      conversationId,
    });
  });

  it('accepts and trims a message payload', () => {
    expect(
      parseSendMessage({
        conversationId,
        clientMessageId: '  client-1  ',
        body: '  Hello  ',
      }),
    ).toEqual({
      conversationId,
      clientMessageId: 'client-1',
      body: 'Hello',
    });
  });

  it('rejects a payload that tries to assert an actor identity', () => {
    expectValidationError(() =>
      parseSendMessage({
        conversationId,
        clientMessageId: 'client-1',
        body: 'Hello',
        userId: 'attacker',
      }),
    );
  });

  it('rejects a non-object, an array and a missing conversation id', () => {
    expectValidationError(() => parseConversationRef(null));
    expectValidationError(() => parseConversationRef([conversationId]));
    expectValidationError(() => parseConversationRef({}));
  });

  it('rejects a non-UUID conversation id before any database lookup', () => {
    expectValidationError(() =>
      parseConversationRef({ conversationId: 'conv-1' }),
    );
  });

  it('rejects an empty or oversized body and an oversized idempotency key', () => {
    expectValidationError(() =>
      parseSendMessage({
        conversationId,
        clientMessageId: 'client-1',
        body: '   ',
      }),
    );
    expectValidationError(() =>
      parseSendMessage({
        conversationId,
        clientMessageId: 'client-1',
        body: 'a'.repeat(4_001),
      }),
    );
    expectValidationError(() =>
      parseSendMessage({
        conversationId,
        clientMessageId: 'c'.repeat(101),
        body: 'Hello',
      }),
    );
  });

  it('accepts only a non-negative decimal read cursor', () => {
    expect(parseMarkRead({ conversationId, sequence: '0' })).toEqual({
      conversationId,
      sequence: '0',
    });
    expect(parseMarkRead({ conversationId, sequence: '42' }).sequence).toBe(
      '42',
    );

    expectValidationError(() =>
      parseMarkRead({ conversationId, sequence: '-1' }),
    );
    expectValidationError(() =>
      parseMarkRead({ conversationId, sequence: '1.5' }),
    );
    expectValidationError(() => parseMarkRead({ conversationId, sequence: 1 }));
  });

  it('rejects every field on a payload-free event', () => {
    expect(() => parseEmptyPayload(undefined)).not.toThrow();
    expect(() => parseEmptyPayload({})).not.toThrow();
    expectValidationError(() => parseEmptyPayload({ userId: 'attacker' }));
  });
});
