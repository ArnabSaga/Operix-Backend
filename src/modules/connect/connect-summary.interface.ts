import type { ChatConversationType } from '../../../generated/prisma/enums.js';
import type { ChatSummaryActionItem } from './connect.interface.js';
import type { ConnectSummaryRange } from './connect-summary.constant.js';

/**
 * Internal CONNECT-AI1 types.
 *
 * These never cross the HTTP boundary; the public response contract lives in
 * `connect.interface.ts`.
 */
export interface SelectedSummaryMessage {
  sequence: bigint;
  body: string;
  createdAt: Date;
  authorName: string;
}

export interface SummaryMessageSelection {
  range: ConnectSummaryRange;
  messages: SelectedSummaryMessage[];
  /** Requested range boundaries; `null` means the range is open-ended. */
  window: {
    from: string | null;
    to: string | null;
  };
  /** LAST_50 found older messages outside its fixed window. */
  latestLimitExceeded: boolean;
  /** A non-LAST_50 range held more than the generic message cap. */
  countLimited: boolean;
  /** The selected messages exceeded the character cap. */
  characterLimited: boolean;
}

export interface ConnectSummaryPromptInput {
  conversationType: ChatConversationType;
  title: string;
  range: ConnectSummaryRange;
  messages: readonly SelectedSummaryMessage[];
}

export interface ConnectSummaryAnalysis {
  summary: string;
  highlights: string[];
  actionItems: ChatSummaryActionItem[];
  limitations: string[];
}

export type ConnectSummaryValidationFailureReason =
  | 'invalid_json'
  | 'invalid_shape'
  | 'invalid_summary'
  | 'invalid_highlights'
  | 'invalid_action_items'
  | 'invalid_limitations'
  | 'invalid_source_reference';

export type ConnectSummaryValidationResult =
  | { ok: true; analysis: ConnectSummaryAnalysis }
  | { ok: false; reason: ConnectSummaryValidationFailureReason };
