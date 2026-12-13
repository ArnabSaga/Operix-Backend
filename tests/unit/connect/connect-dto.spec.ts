import { isReactionEmoji } from '../../../src/modules/connect/dto/add-reaction.dto';

describe('CONNECT-B2 reaction validation', () => {
  it('accepts single and multi-code-point emoji', () => {
    expect(isReactionEmoji('👍')).toBe(true);
    expect(isReactionEmoji('❤️')).toBe(true);
    expect(isReactionEmoji('👨‍👩‍👧')).toBe(true);
    expect(isReactionEmoji('🏳️‍🌈')).toBe(true);
    expect(isReactionEmoji('+1')).toBe(true);
  });

  it('rejects blank, whitespace and control characters', () => {
    expect(isReactionEmoji('')).toBe(false);
    expect(isReactionEmoji(' ')).toBe(false);
    expect(isReactionEmoji('two words')).toBe(false);
    expect(isReactionEmoji('bad\u0007token')).toBe(false);
    expect(isReactionEmoji('line\nbreak')).toBe(false);
    expect(isReactionEmoji('delete\u007f')).toBe(false);
  });

  it('rejects values longer than 64 characters', () => {
    expect(isReactionEmoji('x'.repeat(64))).toBe(true);
    expect(isReactionEmoji('x'.repeat(65))).toBe(false);
  });
});
