import { UserRole, UserStatus } from '../../../generated/prisma/enums';
import {
  aggregateReactions,
  mapMessage,
  mapMessagePreview,
  resolveConversationTitle,
} from '../../../src/modules/connect/connect.mapper';

const createdAt = new Date('2026-12-13T09:00:00.000Z');

const author = {
  publicId: '11111111-1111-4111-8111-111111111111',
  name: 'Member A',
  role: UserRole.MEMBER,
  status: UserStatus.ACTIVE,
};

describe('CONNECT-B2 mappers', () => {
  it('aggregates reactions with counts, viewer state and stable ordering', () => {
    const summary = aggregateReactions(
      [
        { emoji: '👍', userId: 'u1' },
        { emoji: '👍', userId: 'u2' },
        { emoji: '❤️', userId: 'u2' },
        { emoji: '🎉', userId: 'u3' },
      ],
      'u2',
    );

    expect(summary).toEqual([
      { emoji: '👍', count: 2, reactedByViewer: true },
      { emoji: '❤️', count: 1, reactedByViewer: true },
      { emoji: '🎉', count: 1, reactedByViewer: false },
    ]);
  });

  it('serializes the message sequence as a decimal string', () => {
    const message = mapMessage(
      {
        publicId: '22222222-2222-4222-8222-222222222222',
        sequence: 9007199254740993n,
        body: 'Hello',
        clientMessageId: 'client-1',
        createdAt,
        author,
        reactions: [],
      },
      author.publicId,
      '33333333-3333-4333-8333-333333333333',
    );

    expect(message.sequence).toBe('9007199254740993');
    expect(typeof message.sequence).toBe('string');
    expect(message.id).toBe('22222222-2222-4222-8222-222222222222');
    expect(message.conversationId).toBe('33333333-3333-4333-8333-333333333333');
    expect(message.createdAt).toBe('2026-12-13T09:00:00.000Z');
  });

  it('truncates only long previews', () => {
    const short = mapMessagePreview({
      publicId: 'a',
      sequence: 1n,
      body: 'Short',
      createdAt,
      author,
    });
    expect(short.preview).toBe('Short');

    const long = mapMessagePreview({
      publicId: 'b',
      sequence: 2n,
      body: 'x'.repeat(250),
      createdAt,
      author,
    });
    expect(long.preview).toHaveLength(201);
    expect(long.preview.endsWith('…')).toBe(true);
  });

  it('derives a direct-conversation title from the counterpart', () => {
    const title = resolveConversationTitle(
      'DIRECT',
      null,
      [
        {
          userId: 'viewer',
          user: { ...author, publicId: 'viewer-public', name: 'Viewer' },
        },
        {
          userId: 'other',
          user: { ...author, publicId: 'other-public', name: 'Other' },
        },
      ],
      'viewer',
    );

    expect(title).toBe('Other');
  });

  it('uses the channel name for channel conversations', () => {
    expect(
      resolveConversationTitle('CHANNEL', 'Pharmacy Ops', [], 'viewer'),
    ).toBe('Pharmacy Ops');
  });
});
