import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { SummarizeConversationDto } from '../../../src/modules/connect/dto/summarize-conversation.dto';
import { CONNECT_SUMMARY_RANGE } from '../../../src/modules/connect/connect-summary.constant';

async function validateDto(
  input: Record<string, unknown>,
): Promise<ValidationError[]> {
  const instance = plainToInstance(SummarizeConversationDto, input);
  return validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}

function properties(errors: readonly ValidationError[]): string[] {
  return errors.map((error) => error.property);
}

describe('CONNECT-AI1 summary DTO validation', () => {
  it('defaults to LAST_50 when no body is supplied', async () => {
    const instance = plainToInstance(SummarizeConversationDto, {});

    expect(instance.range).toBe(CONNECT_SUMMARY_RANGE.LAST_50);
    expect(await validateDto({})).toHaveLength(0);
  });

  it('accepts every supported range', async () => {
    for (const range of Object.values(CONNECT_SUMMARY_RANGE)) {
      const errors = await validateDto({
        range,
        ...(range === CONNECT_SUMMARY_RANGE.CUSTOM
          ? {
              from: '2026-12-01T00:00:00.000Z',
              to: '2026-12-02T00:00:00.000Z',
            }
          : {}),
      });

      expect({ range, errors: properties(errors) }).toEqual({
        range,
        errors: [],
      });
    }
  });

  it('requires both bounds for CUSTOM', async () => {
    const missingFrom = await validateDto({
      range: CONNECT_SUMMARY_RANGE.CUSTOM,
      to: '2026-12-02T00:00:00.000Z',
    });
    const missingTo = await validateDto({
      range: CONNECT_SUMMARY_RANGE.CUSTOM,
      from: '2026-12-01T00:00:00.000Z',
    });
    const missingBoth = await validateDto({
      range: CONNECT_SUMMARY_RANGE.CUSTOM,
    });

    expect(properties(missingFrom)).toContain('from');
    expect(properties(missingTo)).toContain('to');
    expect(properties(missingBoth)).toEqual(
      expect.arrayContaining(['from', 'to']),
    );
  });

  it('accepts an explicit UTC offset as an absolute instant', async () => {
    const errors = await validateDto({
      range: CONNECT_SUMMARY_RANGE.CUSTOM,
      from: '2026-12-01T06:00:00+06:00',
      to: '2026-12-02T00:00:00Z',
    });

    expect(errors).toHaveLength(0);
  });

  it('rejects a zone-less bound instead of interpreting it locally', async () => {
    const errors = await validateDto({
      range: CONNECT_SUMMARY_RANGE.CUSTOM,
      from: '2026-12-01T00:00:00',
      to: '2026-12-02T00:00:00Z',
    });

    expect(properties(errors)).toContain('from');
  });

  it('rejects a date-only bound', async () => {
    const errors = await validateDto({
      range: CONNECT_SUMMARY_RANGE.CUSTOM,
      from: '2026-12-01',
      to: '2026-12-02T00:00:00Z',
    });

    expect(properties(errors)).toContain('from');
  });

  it('rejects an unsupported range', async () => {
    const errors = await validateDto({ range: 'LAST_WEEK' });

    expect(properties(errors)).toContain('range');
  });

  it('accepts bounds on a non-CUSTOM range for the service to reject', async () => {
    // DTO-level validation deliberately skips bounds on other ranges; the
    // service turns an ignored bound into CONNECT_SUMMARY_RANGE_INVALID rather
    // than silently discarding caller input.
    const errors = await validateDto({
      range: CONNECT_SUMMARY_RANGE.LAST_50,
      from: '2026-12-01T00:00:00Z',
    });

    expect(errors).toHaveLength(0);
  });

  it('trims supplied bounds', () => {
    const instance = plainToInstance(SummarizeConversationDto, {
      range: CONNECT_SUMMARY_RANGE.CUSTOM,
      from: '  2026-12-01T00:00:00Z  ',
      to: '  2026-12-02T00:00:00Z  ',
    });

    expect(instance.from).toBe('2026-12-01T00:00:00Z');
    expect(instance.to).toBe('2026-12-02T00:00:00Z');
  });

  it('rejects an unknown parameter instead of silently ignoring it', async () => {
    const errors = await validateDto({ limit: 10 });

    expect(properties(errors)).toContain('limit');
  });
});
