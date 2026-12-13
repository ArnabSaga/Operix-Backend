import {
  CONNECT_SUMMARY_ACTION_ITEMS_MAX_ITEMS,
  CONNECT_SUMMARY_ACTION_MAX_LENGTH,
  CONNECT_SUMMARY_HIGHLIGHTS_MAX_ITEMS,
  CONNECT_SUMMARY_HIGHLIGHT_MAX_LENGTH,
  CONNECT_SUMMARY_LIMITATIONS_MAX_ITEMS,
  CONNECT_SUMMARY_LIMITATION_MAX_LENGTH,
  CONNECT_SUMMARY_MAX_OUTPUT_TOKENS,
  CONNECT_SUMMARY_MENTION_MAX_LENGTH,
  CONNECT_SUMMARY_SOURCE_SEQUENCES_MAX_ITEMS,
  CONNECT_SUMMARY_SUMMARY_MAX_LENGTH,
} from '../../../src/modules/connect/connect-summary.constant';
import { parseConnectSummary } from '../../../src/modules/connect/connect-summary.validator';

const ALLOWED = new Set(['1', '2', '3']);

function validAnalysis() {
  return {
    summary: 'The team agreed to prepare the batch report by Friday.',
    highlights: ['The report owner was confirmed.'],
    actionItems: [
      {
        action: 'Prepare the batch report.',
        ownerMentioned: 'Member A',
        dueDateMentioned: 'Friday',
        sourceSequences: ['1', '2'],
      },
    ],
    limitations: [],
  };
}

function parse(value: unknown, allowed: ReadonlySet<string> = ALLOWED) {
  return parseConnectSummary(JSON.stringify(value), allowed);
}

describe('parseConnectSummary', () => {
  it('accepts a grounded structured summary', () => {
    const result = parse(validAnalysis());

    expect(result).toEqual({
      ok: true,
      analysis: validAnalysis(),
    });
  });

  it('maps an empty owner or deadline mention to null', () => {
    const analysis = validAnalysis();
    analysis.actionItems[0]!.ownerMentioned = '';
    analysis.actionItems[0]!.dueDateMentioned = '   ';
    analysis.actionItems[0]!.sourceSequences = [];

    const result = parse(analysis);

    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(result.analysis.actionItems[0]).toEqual({
        action: 'Prepare the batch report.',
        ownerMentioned: null,
        dueDateMentioned: null,
        sourceSequences: [],
      });
    }
  });

  it('deduplicates repeated source sequences', () => {
    const analysis = validAnalysis();
    analysis.actionItems[0]!.sourceSequences = ['1', '1', '2'];

    const result = parse(analysis);

    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(result.analysis.actionItems[0]?.sourceSequences).toEqual([
        '1',
        '2',
      ]);
    }
  });

  it('rejects invalid JSON', () => {
    expect(parseConnectSummary('not json', ALLOWED)).toEqual({
      ok: false,
      reason: 'invalid_json',
    });
  });

  it('rejects a root with a missing or extra key', () => {
    const missing = validAnalysis() as unknown as Record<string, unknown>;
    delete missing.summary;

    expect(parse(missing)).toEqual({ ok: false, reason: 'invalid_shape' });
    expect(parse({ ...validAnalysis(), extra: true })).toEqual({
      ok: false,
      reason: 'invalid_shape',
    });
  });

  it('rejects an empty or oversized summary', () => {
    expect(parse({ ...validAnalysis(), summary: '   ' })).toEqual({
      ok: false,
      reason: 'invalid_summary',
    });
    expect(
      parse({
        ...validAnalysis(),
        summary: 'x'.repeat(CONNECT_SUMMARY_SUMMARY_MAX_LENGTH + 1),
      }),
    ).toEqual({ ok: false, reason: 'invalid_summary' });
  });

  it('rejects an oversized highlight list or entry', () => {
    expect(
      parse({
        ...validAnalysis(),
        highlights: Array.from(
          { length: CONNECT_SUMMARY_HIGHLIGHTS_MAX_ITEMS + 1 },
          () => 'point',
        ),
      }),
    ).toEqual({ ok: false, reason: 'invalid_highlights' });

    expect(
      parse({
        ...validAnalysis(),
        highlights: ['x'.repeat(CONNECT_SUMMARY_HIGHLIGHT_MAX_LENGTH + 1)],
      }),
    ).toEqual({ ok: false, reason: 'invalid_highlights' });
  });

  it('rejects an oversized limitation list', () => {
    expect(
      parse({
        ...validAnalysis(),
        limitations: Array.from(
          { length: CONNECT_SUMMARY_LIMITATIONS_MAX_ITEMS + 1 },
          () => 'caveat',
        ),
      }),
    ).toEqual({ ok: false, reason: 'invalid_limitations' });
  });

  it('rejects an action item with an unknown or missing field', () => {
    const unknown = validAnalysis();
    const item = unknown.actionItems[0] as unknown as Record<string, unknown>;
    item.priority = 'HIGH';

    expect(parse(unknown)).toEqual({
      ok: false,
      reason: 'invalid_action_items',
    });

    const missing = validAnalysis();
    const missingItem = missing.actionItems[0] as unknown as Record<
      string,
      unknown
    >;
    delete missingItem.dueDateMentioned;

    expect(parse(missing)).toEqual({
      ok: false,
      reason: 'invalid_action_items',
    });
  });

  it('rejects a non-string owner and an oversized source list', () => {
    const nonString = validAnalysis();
    (
      nonString.actionItems[0] as unknown as Record<string, unknown>
    ).ownerMentioned = 42;

    expect(parse(nonString)).toEqual({
      ok: false,
      reason: 'invalid_action_items',
    });

    const oversized = validAnalysis();
    oversized.actionItems[0]!.sourceSequences = Array.from(
      { length: CONNECT_SUMMARY_SOURCE_SEQUENCES_MAX_ITEMS + 1 },
      () => '1',
    );

    expect(parse(oversized)).toEqual({
      ok: false,
      reason: 'invalid_source_reference',
    });
  });

  it('rejects a fabricated source sequence', () => {
    const analysis = validAnalysis();
    analysis.actionItems[0]!.sourceSequences = ['99'];

    expect(parse(analysis)).toEqual({
      ok: false,
      reason: 'invalid_source_reference',
    });
  });

  it('rejects a malformed source sequence', () => {
    const analysis = validAnalysis();
    analysis.actionItems[0]!.sourceSequences = ['-1'];

    expect(parse(analysis)).toEqual({
      ok: false,
      reason: 'invalid_source_reference',
    });

    const leadingZero = validAnalysis();
    leadingZero.actionItems[0]!.sourceSequences = ['01'];

    expect(parse(leadingZero)).toEqual({
      ok: false,
      reason: 'invalid_source_reference',
    });
  });

  it('accepts a Bengali or mixed-language summary without altering it', () => {
    const result = parse({
      summary: 'দলটি শুক্রবার ব্যাচ রিপোর্ট জমা দিতে সম্মত হয়েছে।',
      highlights: ['Due date: Friday, confirmed by the team.'],
      actionItems: [],
      limitations: [],
    });

    expect(result.ok).toBe(true);

    if (result.ok) {
      expect(result.analysis.summary).toBe(
        'দলটি শুক্রবার ব্যাচ রিপোর্ট জমা দিতে সম্মত হয়েছে।',
      );
    }
  });

  it('accepts empty arrays for a conversation with no actions or caveats', () => {
    const result = parse({
      summary: 'The conversation only shares schedule information.',
      highlights: [],
      actionItems: [],
      limitations: [],
    });

    expect(result.ok).toBe(true);
  });

  it('budgets enough output tokens for the largest valid response', () => {
    // Conservative character bound of one maximal valid response. Each source
    // sequence is at most 19 digits plus JSON quoting and a separator.
    const sourceSequenceBudget = 24;
    const maxCharacters =
      CONNECT_SUMMARY_SUMMARY_MAX_LENGTH +
      CONNECT_SUMMARY_HIGHLIGHTS_MAX_ITEMS *
        CONNECT_SUMMARY_HIGHLIGHT_MAX_LENGTH +
      CONNECT_SUMMARY_ACTION_ITEMS_MAX_ITEMS *
        (CONNECT_SUMMARY_ACTION_MAX_LENGTH +
          CONNECT_SUMMARY_MENTION_MAX_LENGTH * 2 +
          CONNECT_SUMMARY_SOURCE_SEQUENCES_MAX_ITEMS * sourceSequenceBudget) +
      CONNECT_SUMMARY_LIMITATIONS_MAX_ITEMS *
        CONNECT_SUMMARY_LIMITATION_MAX_LENGTH;

    // Four characters per token is the optimistic English ratio; the chosen
    // budget must still cover the legal maxima so a compliant answer cannot be
    // truncated mid-JSON on every attempt.
    expect(Math.ceil(maxCharacters / 4)).toBeLessThanOrEqual(
      CONNECT_SUMMARY_MAX_OUTPUT_TOKENS,
    );
  });
});
