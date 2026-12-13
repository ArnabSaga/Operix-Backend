# CONNECT-N1 — Direct Message notifications

Status: implemented locally, uncommitted, awaiting owner review.
Baseline: `ac470e2 feat(connect): implement authorized advanced message search and harden reactions` (CONNECT-B4).
Migrations: unchanged (25). No schema change was required.

## 1. Scope actually implemented

Included:

- one notification per successfully persisted **one-to-one Direct Message**;
- the notification is created for the **receiving participant only**;
- creation happens **inside the same transaction** as the message row;
- real-time `notification:created` delivery to the receiver's private user room;
- the existing Notification model, list, unread-count, type filter and mark-read
  contracts are reused unchanged;
- the notification target is the conversation **public UUID** via the
  `CHAT_CONVERSATION` discriminator that `resolvePublicReference` already knows.

Excluded (unchanged from the proposal, and not silently added):

- channel message notifications, @mentions, email, push, digests;
- notification preference tables or per-type opt-outs;
- conversation-targeted bulk read synchronization;
- any frontend change, AI summary, attachment or call feature.

No existing approved requirement contradicts the DM-only policy. PRD §39 lists
operational notifications; PRD §37 lists `NOTIFICATION_CREATED` as a real-time
event and PRD NOT-FR-001/002 require notification for important events delivered
in-app, which this stage satisfies for Direct Messages. The DM-specific scope is
recorded in `resource/PRD.md` §39.2.

## 2. Message-to-notification transaction design

`ChatMessageService.sendMessage` already runs one `prisma.$transaction`:

1. `ChatAccessService.loadReadableConversation` — participant row plus, for TEAM
   channels, live Team eligibility. A caller who cannot read the conversation
   never reaches message persistence.
2. `assertConversationAcceptsMessages` — a DIRECT conversation whose counterpart
   is not `ACTIVE` is read-only (`409 CONNECT_CONVERSATION_READ_ONLY`).
3. `clientMessageId` replay check — an existing row returns the stored message
   with `created: false` before any write.
4. Sequence allocation (`UPDATE ... RETURNING` on the conversation row).
5. `chat_message` insert.
6. **CONNECT-N1**: `createDirectMessageNotification(tx, ...)` inserts the
   receiver's `notification` row in the same transaction.
7. Commit.

Consequences:

- a rolled-back send leaves neither a message nor a notification;
- a committed send cannot be missing its notification;
- a duplicate `clientMessageId` never reaches step 6, because step 3 returns
  early, so a retry cannot duplicate the notification;
- the losing side of a concurrent same-`clientMessageId` race rolls back its
  message **and** its notification before re-reading the winner.

The notification write therefore does not need an outbox or a retry queue. The
guarantee is transactional persistence equality with the message, not
"best-effort".

## 3. Recipient resolution

The recipient is derived from the stored DIRECT conversation endpoints:

```
directUserOneId / directUserTwoId
        ↓
recipient = the endpoint that is not the authenticated sender
```

The request body has no recipient field, so a caller cannot inject one. The
shared `clientMessageId` idempotency key is scoped to the author and protects the
notification as well, because it protects the message insert.

Defensive invariants abort the send (rolling the message back) rather than
persisting an un-notifiable message:

- a DIRECT row with a missing endpoint;
- a DIRECT row whose endpoints are identical;
- a sender who is not an endpoint of the stated conversation.

## 4. Notification content and payload contract

Persisted row:

| Field            | Value                                                   |
| ---------------- | ------------------------------------------------------- |
| `receiverId`     | derived receiving participant (internal id)             |
| `actorId`        | authenticated sender (internal id)                      |
| `type`           | `DIRECT_MESSAGE_RECEIVED`                               |
| `title`          | `New direct message`                                    |
| `body`           | `<sender display name> sent you a direct message.`      |
| `targetType`     | `CHAT_CONVERSATION`                                     |
| `targetId`       | conversation internal cuid (never returned to a client) |
| `targetPublicId` | conversation public UUID (returned as `targetId`)       |

The message body is **not** copied into the notification. The only content is
the sender's display name, which the recipient can already see inside the
conversation. No authentication material, session data, unrelated Team data or
other participants' messages are stored.

The REST shape is the existing `SafeNotificationResponse` produced by
`mapNotificationResponse`; no new response type was invented:

```
{
  id, type, title, body,
  targetType: "CHAT_CONVERSATION",
  targetId: "<conversation public uuid>",
  readAt: null, resolvedAt: null, resolution: null,
  actionState: "ACTIONABLE",
  createdAt, isRead: false,
  actor: { id: "<sender public uuid>", name: "<sender display name>" }
}
```

Because `targetPublicId` is written at creation time, the notification never
requires the resolver to expose a cuid later, and `actionState` is `ACTIONABLE`
(the row has a usable public target).

Why the helper writes the row directly instead of calling
`createNotification`: that shared writer returns `void` and re-resolves the
target public reference with an extra query, while the conversation UUID is
already loaded. The direct `notification.create` uses the shared projection and
mapper, and matches the existing direct writes in `task-distribution.service.ts`
and `registration.service.ts`. No second notification model or response shape is
introduced.

## 5. Real-time event contract

New server event on the existing `/connect` namespace:

```
event:   notification:created
room:    user:<receiver internal id>        (never a conversation room)
payload: SafeNotificationResponse            (identical to the REST item)
```

- Emission happens strictly after commit, in `ChatMessageService.sendMessage`,
  next to the existing `message:created` publication.
- Only the receiver's user room is targeted. The payload is never broadcast to a
  conversation room, so other participants and unrelated Super Admins cannot
  observe it.
- Delivery is best effort: a detached or failing transport is logged and
  swallowed. It cannot invalidate the committed message or notification.
- No second Socket.IO gateway, namespace or adapter was added.

Recovery: a client that misses the event reconciles with
`GET /api/v1/notifications` (and `GET /api/v1/notifications/unread-count`),
which are receiver-scoped and unchanged.

## 6. Unread counts and read state

Two counters remain distinct and are never summed:

**Connect unread messages** — derived from `chat_read_position` and message
eligibility, displayed in the Connect conversation list.

**Global unread notifications** — derived from `notification.readAt`, displayed
in the application notification bell.

Behavior implemented:

- a new DM notification is unread (`readAt: null`;
  `GET /notifications/unread-count` includes it);
- reading the notification does not change the conversation's Connect unread
  count;
- reading the conversation does not mark the notification read, and vice versa;
- `PATCH /notifications/:id/read` remains the only per-item read transition, and
  `PATCH /notifications/read-all` remains the only bulk transition;
- there is no conversation-targeted bulk read sync, so no unrelated notification
  can be silently marked read.

## 7. Idempotency and failure evidence

Covered by unit and disposable-database integration tests:

| Case                                          | Expected                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------- |
| first successful DM send                      | one message, one receiver notification                                  |
| same `clientMessageId` retry                  | no additional message or notification (`created: false`)                |
| same key, different body                      | `409 CONNECT_MESSAGE_ID_REUSED`, still one notification                 |
| concurrent duplicate send                     | one message, one notification                                           |
| inactive counterpart                          | `409 CONNECT_CONVERSATION_READ_ONLY`, zero messages, zero notifications |
| channel message                               | zero notifications                                                      |
| third party sending into a DM                 | `404 CONNECT_CONVERSATION_NOT_FOUND`, zero notifications                |
| another user reading/marking the notification | `404 NOTIFICATION_NOT_FOUND`                                            |

## 8. Security posture

- The sender identity is the authenticated viewer; the recipient is server-derived.
- Conversation membership authorization is the same `ChatAccessService` gate REST
  and the gateway already use.
- `ACTIVE` account rules are preserved: an inactive counterpart makes the DM
  read-only, so no notification is written.
- Error behavior stays privacy-safe (`404` for inaccessible conversations and
  foreign notifications).
- No Super Admin bypass exists for unrelated DMs.
- Message bodies and notification-sensitive content are not logged.

## 9. Residual limitations

1. **One notification per message.** A burst of DMs produces a burst of bell
   entries; no aggregation, throttling or digest exists. A digest requires a
   separate product decision and schema.
2. **No notification preferences.** There is no per-user mute/opt-out for DM
   notifications, because no preference table is approved.
3. **Notification read state is not synchronized with conversation reads.** The
   bell count can stay above zero after a conversation is read. This is
   deliberate: silently marking notifications read would violate the
   read/resolved contract, and no target-scoped bulk read API exists.
4. **Real-time delivery is at-most-once and best effort.** Persistence is
   transactional and durable; the socket packet is not. Recovery is REST.
5. **Single-instance fan-out.** The publisher uses the CONNECT-B3 in-process
   registry; a second Node instance would need a shared adapter/bus.
6. **The notification target is a creation-time snapshot.** The conversation
   public UUID is stored, not re-resolved. If a conversation is ever deleted,
   the notification survives with a dangling public target (`actionState` stays
   `ACTIONABLE` because the field is non-null); a client must handle a `404` when
   navigating. No conversation deletion flow exists today.
7. **Historical notifications from removed participants are not cleaned up.**
   The receiver is fixed at creation and their user row cascade removes their
   notifications; no membership-based cleanup policy is approved.
8. **A Super Admin can still create a TEAM channel they cannot read.** Carried
   from CONNECT-B3/B4; unchanged by N1.
9. **A pre-existing cross-suite isolation defect remains.**
   `kpi-workspace.spec.ts` leaves a `kpi-*` MEMBER behind and
   `dashboard-top-contributors.spec.ts` fails closed on a dirty database. Not
   caused by this stage; suites are run in separate groups.
10. **The pre-existing task integration failure remains unchanged.**
    `tests/integration/modules/tasks/team-responsibility.spec.ts:498` expects 2
    and receives 3 on the current date.

## 10. Verification

All commands below were executed on this working tree. Integration and
notification suites ran against throwaway PostgreSQL 18.1 databases created for
this stage (`operix_n1_test`, `operix_n1_non_task`, `operix_n1_task`); the shared
Neon database and `.env.test.local` were never contacted.

| Gate                                                                  | Result                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------ |
| `pnpm prisma:validate`                                                | pass                                                   |
| `pnpm typecheck`                                                      | pass                                                   |
| `pnpm lint`                                                           | pass (0 errors)                                        |
| `pnpm format:check`                                                   | pass                                                   |
| `pnpm build`                                                          | pass                                                   |
| `pnpm test:unit`                                                      | **129 suites / 1233 tests pass** (+1 suite, +13 tests) |
| `pnpm prisma:deploy` from empty                                       | 25/25 migrations                                       |
| Connect integration (`connect`, `realtime`, `search`, `notification`) | **62/62** (14 + 19 + 16 + 13)                          |
| Connect + notifications + auth integration                            | **70/70** across 8 suites                              |
| Non-task integration group, fresh database                            | **22 suites / 162 tests pass**                         |
| Task module, own fresh database                                       | **168/169**                                            |
| `git diff --check`                                                    | clean                                                  |

The single task failure is the pre-existing, unrelated
`tests/integration/modules/tasks/team-responsibility.spec.ts:498` assertion
(`Expected: 2`, `Received: 3`). It is reproduced on a fresh database and was not
weakened.

## 11. Suggested commit message

```
feat(connect): notify recipients of Direct Messages

Implement CONNECT-N1 on the existing notification infrastructure:

- Derive the receiving participant from the stored DIRECT conversation
  endpoints and write one DIRECT_MESSAGE_RECEIVED notification in the same
  transaction as the message, so a rollback leaves neither and a
  clientMessageId retry cannot duplicate the notification.
- Reuse the Notification model and response contract; target the conversation
  by its public UUID with targetType CHAT_CONVERSATION and keep the message
  body out of the persisted notification.
- Exclude channel messages and the sender, keep an inactive counterpart
  read-only, and preserve the privacy-safe 404 for inaccessible conversations
  and foreign notifications.
- Publish notification:created to the receiver's private user room after
  commit, keeping persistence durable and socket delivery best effort.
- Keep Connect unread messages and global unread notifications as separate
  counters with explicit read transitions only.

Verified with 129 unit suites/1233 tests, 62/62 Connect integration tests,
70/70 Connect/notification/auth tests, 22 non-task suites (162 tests) and the
task module at 168/169 on fresh disposable databases.

Refs: CONNECT-N1
```
