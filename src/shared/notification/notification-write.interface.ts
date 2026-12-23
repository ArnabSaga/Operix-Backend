export interface NotificationWriteInput {
  receiverId: string;
  actorId?: string | null;
  type: string;
  title: string;
  body: string;
  targetType?: string | null;
  targetId?: string | null;
  /**
   * Stable idempotency key for one logical notification per receiver/event.
   * A unique index on `Notification.dedupeKey` makes concurrent retries safe.
   */
  dedupeKey?: string | null;
}
