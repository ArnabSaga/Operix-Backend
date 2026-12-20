import {
  ASSISTANT_HISTORY_MAX_CHARACTERS,
  ASSISTANT_HISTORY_MAX_MESSAGES,
} from './assistant-conversation.constant.js';
import type {
  AssistantHistoryRow,
  AssistantHistoryTurn,
} from './assistant-conversation.interface.js';

export interface AssistantHistoryLimits {
  maxMessages: number;
  maxCharacters: number;
}

const DEFAULT_LIMITS: AssistantHistoryLimits = {
  maxMessages: ASSISTANT_HISTORY_MAX_MESSAGES,
  maxCharacters: ASSISTANT_HISTORY_MAX_CHARACTERS,
};

/**
 * Bounds prior conversation context deterministically without ever discarding
 * the newest turns first. Callers pass messages in chronological order; the
 * result is also chronological and only contains prior completed turns.
 */
export function buildAssistantConversationHistory(
  messages: readonly AssistantHistoryRow[],
  limits: AssistantHistoryLimits = DEFAULT_LIMITS,
): AssistantHistoryTurn[] {
  if (limits.maxMessages <= 0 || limits.maxCharacters <= 0) {
    return [];
  }

  const turns: AssistantHistoryTurn[] = messages
    .slice(-limits.maxMessages)
    .map((message) => ({
      role: message.role,
      content: message.content,
    }));

  let totalCharacters = turns.reduce(
    (total, turn) => total + turn.content.length,
    0,
  );

  while (totalCharacters > limits.maxCharacters && turns.length > 1) {
    const removed = turns.shift();
    if (removed === undefined) break;
    totalCharacters -= removed.content.length;
  }

  if (
    turns.length === 1 &&
    turns[0] !== undefined &&
    turns[0].content.length > limits.maxCharacters
  ) {
    turns[0] = {
      ...turns[0],
      content: turns[0].content.slice(0, limits.maxCharacters),
    };
  }

  return turns;
}
