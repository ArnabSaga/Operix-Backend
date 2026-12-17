import { buildAssistantConversationHistory } from '../../../src/modules/assistant/assistant-conversation-history';

describe('buildAssistantConversationHistory', () => {
  it('returns an empty history for no messages or non-positive limits', () => {
    expect(buildAssistantConversationHistory([])).toEqual([]);
    expect(
      buildAssistantConversationHistory([{ role: 'USER', content: 'hello' }], {
        maxMessages: 0,
        maxCharacters: 100,
      }),
    ).toEqual([]);
    expect(
      buildAssistantConversationHistory([{ role: 'USER', content: 'hello' }], {
        maxMessages: 10,
        maxCharacters: 0,
      }),
    ).toEqual([]);
  });

  it('keeps chronological order and drops the oldest turns beyond the message cap', () => {
    const messages = Array.from({ length: 15 }, (_, index) => ({
      role: index % 2 === 0 ? ('USER' as const) : ('ASSISTANT' as const),
      content: `turn-${index + 1}`,
    }));

    const history = buildAssistantConversationHistory(messages);

    expect(history).toHaveLength(12);
    expect(history[0]?.content).toBe('turn-4');
    expect(history[11]?.content).toBe('turn-15');
    expect(history[0]?.role).toBe('ASSISTANT');
  });

  it('drops the oldest turns until the character cap is met while keeping the newest', () => {
    const history = buildAssistantConversationHistory(
      [
        { role: 'USER', content: 'aaaa' }, // 4
        { role: 'ASSISTANT', content: 'bbbb' }, // 4
        { role: 'USER', content: 'cccc' }, // 4
      ],
      { maxMessages: 12, maxCharacters: 9 },
    );

    expect(history).toEqual([
      { role: 'ASSISTANT', content: 'bbbb' },
      { role: 'USER', content: 'cccc' },
    ]);
  });

  it('truncates a single oversized turn rather than exceeding the character cap', () => {
    const history = buildAssistantConversationHistory(
      [{ role: 'ASSISTANT', content: 'abcdefghij' }],
      { maxMessages: 12, maxCharacters: 4 },
    );

    expect(history).toEqual([{ role: 'ASSISTANT', content: 'abcd' }]);
  });
});
