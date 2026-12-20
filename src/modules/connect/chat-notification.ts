import { ChatConversationType } from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../shared/database/transaction-client.type.js';
import type { SafeNotificationResponse } from '../notification/notification.interface.js';
import { mapNotificationResponse } from '../notification/notification.mapper.js';
import { notificationSelect } from '../notification/notification.select.js';
import {
  CONNECT_NOTIFICATION,
  CONNECT_NOTIFICATION_TARGET,
} from './connect.constant.js';

export interface DirectMessageNotificationConversation {
  id: string;
  publicId: string;
  type: ChatConversationType;
  directUserOneId: string | null;
  directUserTwoId: string | null;
}

export interface DirectMessageNotificationInput {
  conversation: DirectMessageNotificationConversation;
  actor: { id: string; name: string };
}

export interface DirectMessageNotificationResult {
  /** Internal id of the receiving participant; never returned to a client. */
  recipientId: string;
  notification: SafeNotificationResponse;
}

/**
 * CONNECT-N1 — the single Direct Message notification writer.
 *
 * It runs inside the transaction that inserts the message, so a notification
 * exists exactly when its message exists: a rolled-back send leaves neither, and
 * a committed send cannot be missing its notification. The recipient is derived
 * from the DIRECT conversation endpoints, never from client input, and the
 * sender is structurally excluded.
 *
 * The writer goes through the shared Notification model, projection and mapper,
 * so the persisted row and the response/payload contract stay identical to the
 * existing notification system. The conversation public UUID is already loaded,
 * so it is written directly instead of being re-resolved by a second query.
 *
 * No message text is persisted here. The body only names the sender, which is
 * already visible to the recipient inside the conversation.
 */
export async function createDirectMessageNotification(
  tx: PrismaTransactionClient,
  input: DirectMessageNotificationInput,
): Promise<DirectMessageNotificationResult | null> {
  if (input.conversation.type !== ChatConversationType.DIRECT) {
    return null;
  }

  const recipientId = resolveDirectRecipient(
    input.conversation,
    input.actor.id,
  );

  if (recipientId === input.actor.id) {
    return null;
  }

  const created = await tx.notification.create({
    data: {
      receiverId: recipientId,
      actorId: input.actor.id,
      type: CONNECT_NOTIFICATION.DIRECT_MESSAGE_RECEIVED,
      title: 'New direct message',
      body: `${input.actor.name} sent you a direct message.`,
      targetType: CONNECT_NOTIFICATION_TARGET.CHAT_CONVERSATION,
      targetId: input.conversation.id,
      targetPublicId: input.conversation.publicId,
    },
    select: notificationSelect,
  });

  return {
    recipientId,
    notification: mapNotificationResponse(created),
  };
}

/**
 * The receiving participant of a DIRECT conversation, resolved from the stored
 * endpoints. A malformed DIRECT row (missing endpoint, or both endpoints equal)
 * aborts the send instead of persisting a message nobody can be notified about.
 */
export function resolveDirectRecipient(
  conversation: Pick<
    DirectMessageNotificationConversation,
    'directUserOneId' | 'directUserTwoId'
  >,
  viewerId: string,
): string {
  const { directUserOneId, directUserTwoId } = conversation;

  if (!directUserOneId || !directUserTwoId) {
    throw new Error('DIRECT conversation is missing a conversation endpoint.');
  }

  if (directUserOneId === directUserTwoId) {
    throw new Error('DIRECT conversation endpoints must be distinct.');
  }

  if (viewerId !== directUserOneId && viewerId !== directUserTwoId) {
    throw new Error(
      'The sender is not an endpoint of this DIRECT conversation.',
    );
  }

  return viewerId === directUserOneId ? directUserTwoId : directUserOneId;
}
