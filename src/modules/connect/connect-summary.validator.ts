import type { ChatSummaryActionItem } from './connect.interface.js';
import {
  CONNECT_SUMMARY_ACTION_ITEMS_MAX_ITEMS,
  CONNECT_SUMMARY_ACTION_MAX_LENGTH,
  CONNECT_SUMMARY_HIGHLIGHTS_MAX_ITEMS,
  CONNECT_SUMMARY_HIGHLIGHT_MAX_LENGTH,
  CONNECT_SUMMARY_LIMITATIONS_MAX_ITEMS,
  CONNECT_SUMMARY_LIMITATION_MAX_LENGTH,
  CONNECT_SUMMARY_MENTION_MAX_LENGTH,
  CONNECT_SUMMARY_SOURCE_SEQUENCES_MAX_ITEMS,
  CONNECT_SUMMARY_SUMMARY_MAX_LENGTH,
} from './connect-summary.constant.js';
import type {
  ConnectSummaryAnalysis,
  ConnectSummaryValidationResult,
} from './connect-summary.interface.js';

const ROOT_KEYS = [
  'summary',
  'highlights',
  'actionItems',
  'limitations',
] as const;

const ACTION_ITEM_KEYS = [
  'action',
  'ownerMentioned',
  'dueDateMentioned',
  'sourceSequences',
] as const;

const SEQUENCE_PATTERN = /^\d{1,19}$/;

/**
 * Authoritative validation of summary output.
 *
 * Constrained decoding guarantees JSON syntax and declared enums, but it does
 * not enforce string lengths, non-empty required text, array bounds, rejected
 * unknown fields, or whether a cited source sequence actually belongs to the
 * input. Nothing leaves the endpoint without passing here, and the same pure
 * function runs again after a semantic retry.
 */
export function parseConnectSummary(
  raw: string,
  allowedSequences: ReadonlySet<string>,
): ConnectSummaryValidationResult {
  const parsed = parseJson(raw);

  if (parsed === undefined) {
    return { ok: false, reason: 'invalid_json' };
  }

  if (!isRecord(parsed) || !hasExactKeys(parsed, ROOT_KEYS)) {
    return { ok: false, reason: 'invalid_shape' };
  }

  const summary = readText(parsed.summary, CONNECT_SUMMARY_SUMMARY_MAX_LENGTH);
  if (summary === null) {
    return { ok: false, reason: 'invalid_summary' };
  }

  const highlights = readStringList(
    parsed.highlights,
    CONNECT_SUMMARY_HIGHLIGHTS_MAX_ITEMS,
    CONNECT_SUMMARY_HIGHLIGHT_MAX_LENGTH,
  );
  if (highlights === null) {
    return { ok: false, reason: 'invalid_highlights' };
  }

  const actionItems = readActionItems(parsed.actionItems, allowedSequences);
  if (!actionItems.ok) {
    return { ok: false, reason: actionItems.reason };
  }

  const limitations = readStringList(
    parsed.limitations,
    CONNECT_SUMMARY_LIMITATIONS_MAX_ITEMS,
    CONNECT_SUMMARY_LIMITATION_MAX_LENGTH,
  );
  if (limitations === null) {
    return { ok: false, reason: 'invalid_limitations' };
  }

  const analysis: ConnectSummaryAnalysis = {
    summary,
    highlights,
    actionItems: actionItems.items,
    limitations,
  };

  return { ok: true, analysis };
}

type ActionItemsResult =
  | { ok: true; items: ChatSummaryActionItem[] }
  | {
      ok: false;
      reason: 'invalid_action_items' | 'invalid_source_reference';
    };

function readActionItems(
  value: unknown,
  allowedSequences: ReadonlySet<string>,
): ActionItemsResult {
  if (
    !Array.isArray(value) ||
    value.length > CONNECT_SUMMARY_ACTION_ITEMS_MAX_ITEMS
  ) {
    return { ok: false, reason: 'invalid_action_items' };
  }

  const items: ChatSummaryActionItem[] = [];

  for (const entry of value) {
    if (!isRecord(entry) || !hasExactKeys(entry, ACTION_ITEM_KEYS)) {
      return { ok: false, reason: 'invalid_action_items' };
    }

    const action = readText(entry.action, CONNECT_SUMMARY_ACTION_MAX_LENGTH);
    if (action === null) {
      return { ok: false, reason: 'invalid_action_items' };
    }

    const ownerMentioned = readOptionalText(
      entry.ownerMentioned,
      CONNECT_SUMMARY_MENTION_MAX_LENGTH,
    );
    const dueDateMentioned = readOptionalText(
      entry.dueDateMentioned,
      CONNECT_SUMMARY_MENTION_MAX_LENGTH,
    );

    if (ownerMentioned === undefined || dueDateMentioned === undefined) {
      return { ok: false, reason: 'invalid_action_items' };
    }

    const sourceSequences = readSourceSequences(
      entry.sourceSequences,
      allowedSequences,
    );

    if (sourceSequences === null) {
      return { ok: false, reason: 'invalid_source_reference' };
    }

    items.push({
      action,
      ownerMentioned,
      dueDateMentioned,
      sourceSequences,
    });
  }

  return { ok: true, items };
}

/**
 * A cited sequence must exist in the exact input the model received. A
 * fabricated reference is treated as invalid output rather than silently
 * stripped, because it is direct evidence of hallucinated grounding.
 */
function readSourceSequences(
  value: unknown,
  allowedSequences: ReadonlySet<string>,
): string[] | null {
  if (
    !Array.isArray(value) ||
    value.length > CONNECT_SUMMARY_SOURCE_SEQUENCES_MAX_ITEMS
  ) {
    return null;
  }

  const sequences: string[] = [];
  const seen = new Set<string>();

  for (const entry of value) {
    if (typeof entry !== 'string') {
      return null;
    }

    const sequence = entry.trim();

    if (!SEQUENCE_PATTERN.test(sequence) || !allowedSequences.has(sequence)) {
      return null;
    }

    if (!seen.has(sequence)) {
      seen.add(sequence);
      sequences.push(sequence);
    }
  }

  return sequences;
}

function readStringList(
  value: unknown,
  maxItems: number,
  maxLength: number,
): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) {
    return null;
  }

  const items: string[] = [];

  for (const entry of value) {
    const text = readText(entry, maxLength);

    if (text === null) {
      return null;
    }

    items.push(text);
  }

  return items;
}

/**
 * Returns `undefined` for an invalid value and `null` for an explicitly empty
 * mention, so "not mentioned" is represented the same way in every response.
 */
function readOptionalText(
  value: unknown,
  maxLength: number,
): string | null | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();

  if (trimmed.length > maxLength) {
    return undefined;
  }

  return trimmed.length === 0 ? null : trimmed;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);

  return (
    keys.length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}

function readText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();

  if (trimmed.length === 0 || trimmed.length > maxLength) {
    return null;
  }

  return trimmed;
}
