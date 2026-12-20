import type { AssistantMessageRole } from '../../../generated/prisma/enums.js';
import type { PaginationMeta } from '../../shared/pagination/pagination.interface.js';
import type {
  AskOperixConversationTurn,
  AskOperixResponse,
} from './assistant.interface.js';

export interface AssistantConversationResponse {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
}

export interface PaginatedAssistantConversationsResponse {
  data: AssistantConversationResponse[];
  meta: PaginationMeta;
}

export interface AssistantMessageResponse {
  id: string;
  conversationId: string;
  sequence: number;
  role: AssistantMessageRole;
  content: string;
  createdAt: string;
  response: AskOperixResponse | null;
}

export interface PaginatedAssistantMessagesResponse {
  data: AssistantMessageResponse[];
  meta: PaginationMeta;
}

export interface SendAssistantMessageResponse {
  conversation: AssistantConversationResponse;
  userMessage: AssistantMessageResponse;
  assistantMessage: AssistantMessageResponse;
}

export interface AssistantHistoryRow {
  role: AssistantMessageRole;
  content: string;
}

export type AssistantHistoryTurn = AskOperixConversationTurn;
