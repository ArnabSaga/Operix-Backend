import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { SearchMessagesQueryDto } from '../../../src/modules/connect/dto/search-messages-query.dto';
import {
  CONNECT_SEARCH_MAX_PAGE_SIZE,
  CONNECT_SEARCH_QUERY_MAX_LENGTH,
} from '../../../src/modules/connect/connect.constant';

async function validateDto(
  input: Record<string, unknown>,
): Promise<ValidationError[]> {
  const instance = plainToInstance(SearchMessagesQueryDto, input);
  return validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}

describe('CONNECT-B4 search DTO validation', () => {
  it('accepts an empty query object as a bounded browse', async () => {
    expect(await validateDto({})).toHaveLength(0);
  });

  it('accepts every supported filter', async () => {
    const errors = await validateDto({
      q: 'monthly invoice',
      conversationId: '11111111-1111-4111-8111-111111111111',
      senderId: '22222222-2222-4222-8222-222222222222',
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-02-01T00:00:00.000Z',
      sort: 'relevance',
      page: 2,
      limit: 10,
    });

    expect(errors).toHaveLength(0);
  });

  it('trims the query text', () => {
    const instance = plainToInstance(SearchMessagesQueryDto, {
      q: '  invoice  ',
    });

    expect(instance.q).toBe('invoice');
  });

  it('rejects a query longer than the bound', async () => {
    const errors = await validateDto({
      q: 'x'.repeat(CONNECT_SEARCH_QUERY_MAX_LENGTH + 1),
    });

    expect(errors.some((error) => error.property === 'q')).toBe(true);
  });

  it('rejects a non-UUID conversation or sender id', async () => {
    const conversation = await validateDto({ conversationId: 'not-a-uuid' });
    const sender = await validateDto({ senderId: 'user-1' });

    expect(
      conversation.some((error) => error.property === 'conversationId'),
    ).toBe(true);
    expect(sender.some((error) => error.property === 'senderId')).toBe(true);
  });

  it('rejects a non-v4 UUID', async () => {
    const errors = await validateDto({
      conversationId: '11111111-1111-1111-1111-111111111111',
    });

    expect(errors.some((error) => error.property === 'conversationId')).toBe(
      true,
    );
  });

  it('rejects an unsupported sort', async () => {
    const errors = await validateDto({ sort: 'random' });

    expect(errors.some((error) => error.property === 'sort')).toBe(true);
  });

  it('rejects an invalid date bound', async () => {
    const errors = await validateDto({ from: 'yesterday' });

    expect(errors.some((error) => error.property === 'from')).toBe(true);
  });

  it('rejects a page size above the bound and a non-positive page', async () => {
    const tooLarge = await validateDto({
      limit: CONNECT_SEARCH_MAX_PAGE_SIZE + 1,
    });
    const zeroPage = await validateDto({ page: 0 });

    expect(tooLarge.some((error) => error.property === 'limit')).toBe(true);
    expect(zeroPage.some((error) => error.property === 'page')).toBe(true);
  });

  it('rejects an unknown parameter instead of silently ignoring it', async () => {
    const errors = await validateDto({ room: 'conversation:1' });

    expect(errors.some((error) => error.property === 'room')).toBe(true);
  });
});
