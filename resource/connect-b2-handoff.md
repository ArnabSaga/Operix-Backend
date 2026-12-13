# CONNECT-B2 — Operix Connect REST foundation

**Status:** implemented locally, uncommitted, awaiting owner review.
**Prerequisite:** CONNECT-B1 committed as `4999b8c` (`feat(connect): establish
secure messaging schema and database migrations`).
**Scope:** secure REST backend for conversations, direct messages, channels,
messages, reactions, read positions and presence preference.

Not included and intentionally absent: WebSocket/Socket.IO, live presence,
message search, AI summaries, file/voice/video, notifications, frontend.

---

## 1. Permission policy decision record

The owner approved the restricted V1 policy before implementation. The decision
is encoded in `src/modules/connect/connect-policy.ts` and pinned by
`tests/unit/connect/connect-policy.spec.ts`.

### Direct messages

| Viewer          | May start a DM with                                          |
| --------------- | ------------------------------------------------------------ |
| SUPER_ADMIN     | any ACTIVE user                                              |
| ADMIN           | SUPER_ADMIN, ADMIN, MEMBER of a Team the Admin administers   |
| MEMBER          | SUPER_ADMIN, their own Team Admin, MEMBERs of their own Team |
| Teamless MEMBER | SUPER_ADMIN only                                             |

Additional rules:

- nobody may start a DM with themselves;
- an INACTIVE or SUSPENDED account may neither start nor receive a new DM;
- a direct conversation becomes read-only when the other endpoint is no longer
  ACTIVE (`CONNECT_CONVERSATION_READ_ONLY`);
- SUPER_ADMIN has no automatic read access to an unrelated direct conversation.

### Channels

- ORGANIZATION: discoverable to every active user; message access still requires
  a participant row.
- TEAM: discoverable and joinable only by live Team members or the Team Admin.
  A Super Admin is not implicitly either.
- PRIVATE: never discoverable; join is invitation-only.
- Channel owner and `ADMIN` participants control membership. Only the owner may
  transfer ownership.
- Losing Team membership revokes Team-channel read and write access immediately,
  even while the materialized participant row still exists.

### Channel creation authority

- ORGANIZATION: SUPER_ADMIN or ADMIN.
- TEAM: SUPER_ADMIN for any Team, ADMIN only for a Team they administer.
- PRIVATE: any active user.

---

## 2. Files

### Created

```
src/modules/connect/connect.constant.ts
src/modules/connect/connect.interface.ts
src/modules/connect/connect.select.ts
src/modules/connect/connect.mapper.ts
src/modules/connect/connect-policy.ts
src/modules/connect/chat-access.service.ts
src/modules/connect/chat-unread.helper.ts
src/modules/connect/chat-conversation.service.ts
src/modules/connect/chat-message.service.ts
src/modules/connect/chat-reaction.service.ts
src/modules/connect/chat-read-position.service.ts
src/modules/connect/chat-presence.service.ts
src/modules/connect/chat-channel.service.ts
src/modules/connect/connect.controller.ts
src/modules/connect/connect-channel.controller.ts
src/modules/connect/connect.module.ts
src/modules/connect/dto/*.ts  (11 DTOs)
tests/unit/connect/connect-policy.spec.ts
tests/unit/connect/connect-mapper.spec.ts
tests/unit/connect/connect-dto.spec.ts
tests/unit/connect/chat-access.service.spec.ts
tests/unit/connect/chat-message.service.spec.ts
tests/unit/connect/chat-read-position.service.spec.ts
tests/integration/modules/connect/connect.spec.ts
resource/connect-b2-handoff.md
```

### Modified

```
src/app.module.ts                     register ConnectModule
src/shared/identity/public-reference.ts  CHAT_CONVERSATION resolution
resource/stage-a-handoff.md           section 15
resource/stage-a-risk-signoff.md      CONNECT-B2 residual notes
```

No Prisma schema or migration change. No existing module behaviour changed.

---

## 3. Endpoint inventory (`/api/v1/connect`)

All routes require an authenticated ACTIVE account and are available to
SUPER_ADMIN, ADMIN and MEMBER subject to the policy above.

| Method | Path                                                                  | Purpose                                            |
| ------ | --------------------------------------------------------------------- | -------------------------------------------------- |
| GET    | `/recipients`                                                         | Eligible DM recipients, optional name/email search |
| POST   | `/conversations/direct`                                               | Create or return the canonical DM                  |
| GET    | `/conversations`                                                      | Participant conversations, paginated               |
| GET    | `/conversations/:conversationId`                                      | Authorized conversation detail                     |
| GET    | `/conversations/:conversationId/messages`                             | Sequence-cursor history                            |
| POST   | `/conversations/:conversationId/messages`                             | Idempotent send                                    |
| POST   | `/conversations/:conversationId/read`                                 | Monotonic read position                            |
| POST   | `/conversations/:conversationId/messages/:messageId/reactions`        | Add reaction                                       |
| DELETE | `/conversations/:conversationId/messages/:messageId/reactions?emoji=` | Remove reaction                                    |
| GET    | `/presence`                                                           | Own durable presence preference                    |
| PATCH  | `/presence`                                                           | Update visibility preference                       |
| GET    | `/channels`                                                           | Discoverable channels                              |
| POST   | `/channels`                                                           | Create channel                                     |
| GET    | `/channels/:conversationId`                                           | Authorized channel detail                          |
| PATCH  | `/channels/:conversationId`                                           | Update name/description                            |
| POST   | `/channels/:conversationId/join`                                      | Join an eligible channel                           |
| POST   | `/channels/:conversationId/participants`                              | Invite participant                                 |
| DELETE | `/channels/:conversationId/participants/:userId`                      | Remove participant                                 |
| POST   | `/channels/:conversationId/leave`                                     | Leave channel                                      |
| POST   | `/channels/:conversationId/transfer-ownership`                        | Transfer ownership                                 |

`conversationId` is the **conversation public UUID** for both DMs and channels.
`chat_channel` has no public id, and no response contains an internal cuid.

---

## 4. Access control

`ChatAccessService.loadReadableConversation` is the single read/write gate:

1. resolve the conversation by public UUID;
2. require a `chat_participant` row for the viewer;
3. for a TEAM channel, require live `Team.adminId` or `TeamMember` eligibility;
4. otherwise return `404 CONNECT_CONVERSATION_NOT_FOUND`.

A missing conversation, a non-participant and a revoked Team member receive the
same 404, so the endpoint cannot be used to probe private existence.

The caller is always `request.operixViewer`, resolved by `ViewerContextGuard`
from the session. No DTO accepts an actor id, sender id or viewer id.
`AccountStatusGuard` rejects INACTIVE and SUSPENDED accounts before any service
runs.

Additional checks:

- message author, reactor and read-position owner must be participants (the
  gate above), and reactions are scoped by `(message.publicId, conversationId)`
  to prevent cross-conversation IDOR;
- channel administration requires ownership or an `ADMIN` participant role;
- ownership transfer requires the current owner;
- the owner can never leave or be removed without transferring ownership first;
- `markRead` rejects a cursor beyond the committed counter and a cursor that
  does not resolve to an existing message.

---

## 5. Direct conversations

`POST /conversations/direct` is create-or-find:

1. resolve the recipient by public UUID and evaluate the policy matrix;
2. inside one transaction, look up the canonical pair;
3. if absent, create the conversation, both participant rows and both read
   positions;
4. if a concurrent request wins the canonical `(LEAST, GREATEST)` unique index,
   catch the unique violation and return the winner.

The response is `{ conversation, created }` with HTTP 200 for both outcomes.
The database remains the authority for pair uniqueness; the service never
pre-creates a "maybe" row.

---

## 6. Message send protocol and idempotency

`POST /conversations/:conversationId/messages` requires `body` (1–4000 trimmed
characters) and `clientMessageId` (1–100 trimmed characters).

Transaction order:

1. load the authorized conversation (participant + live Team check);
2. reject a read-only direct conversation;
3. look up `(authorId, clientMessageId)`; replay if the content matches, conflict
   if it differs;
4. allocate the next sequence:

   ```sql
   UPDATE "chat_conversation"
   SET "sequenceCounter" = "sequenceCounter" + 1,
       "lastMessageAt" = CURRENT_TIMESTAMP,
       "updatedAt" = CURRENT_TIMESTAMP
   WHERE "id" = $1
   RETURNING "sequenceCounter";
   ```

5. insert the message with the returned `BIGINT`;
6. commit.

The `UPDATE` holds the conversation row lock, so concurrent senders serialize
before allocation and sequence order matches commit order. The unique
`(conversationId, sequence)` index is the backstop. A rollback releases the
sequence with the rest of the transaction.

A concurrent duplicate `clientMessageId` loses on the unique
`(authorId, clientMessageId)` index, rolls back its allocation, and the catch
path returns the committed winner. The same key with different content returns
`409 CONNECT_MESSAGE_ID_REUSED`.

Every `sequence`, `sequenceCounter` and `lastReadSequence` is serialized as a
decimal string; no `BigInt` reaches `JSON.stringify`.

---

## 7. History pagination

`GET /conversations/:conversationId/messages` uses conversation-local sequence
cursors, never timestamps or offset pagination.

- default page 50, maximum 100;
- `before` returns older history, `after` returns newer history, and both
  together is a 400;
- rows are returned in ascending sequence order;
- `meta.nextOlderCursor` is set only when older rows remain;
- `meta.nextNewerCursor` is always the newest returned sequence for forward
  polling;
- senders are selected with the message and reactions are loaded with the page,
  so a page is a constant number of queries (no N+1).

Authorization runs before any message query. Global search is not implemented.

---

## 8. Unread and read positions (corrected)

The CONNECT-B1 assumption `sequenceCounter - lastReadSequence` is wrong. Unread
is computed as:

> messages in the conversation with `sequence > lastReadSequence` whose author
> is not the viewer.

It is one grouped SQL query for a whole page of conversations
(`chat-unread.helper.ts`), not a count per conversation. A participant joining a
channel starts at the current committed counter, so pre-join history is not
unread.

Read-position writes are a single atomic upsert:

```sql
INSERT INTO "chat_read_position" (...)
VALUES (...)
ON CONFLICT ("conversationId", "userId")
DO UPDATE SET "lastReadSequence" = GREATEST(
  "chat_read_position"."lastReadSequence",
  EXCLUDED."lastReadSequence"
), ...
```

The position can never move backwards, including from two browser tabs. A future
or non-existent cursor is rejected (`400 CONNECT_READ_SEQUENCE_INVALID`) rather
than clamped.

---

## 9. Reactions

`PRIMARY KEY ("messageId", "userId", "emoji")` makes add/remove naturally
idempotent. The service:

- authorizes the conversation and scopes the message to it;
- validates the emoji (1–64 characters, no whitespace or control characters);
- upserts on add and `deleteMany` on remove;
- treats a concurrent unique violation as success;
- returns true aggregate counts plus `reactedByViewer`.

Real-time reaction broadcast is CONNECT-B3.

---

## 10. Presence preference

`GET/PATCH /presence` reads and writes only
`ChatPresence.visibility` (`EVERYONE` / `NOBODY`). `lastSeenAt` is returned when
present but is never written by CONNECT-B2, and no socket id, IP address or
heartbeat row is stored. ONLINE/AWAY/OFFLINE belongs to CONNECT-B3.

---

## 11. Channels

Creation is one transaction: conversation (`CHANNEL`), channel row, owner
participant (`ADMIN`) and owner read position at 0.

- `TEAM` requires `teamId`; ORGANIZATION/PRIVATE forbid it.
- ADMIN may only create a TEAM channel for an administered Team.
- Join is idempotent and initializes the read position to the current counter.
- Invites are limited to active users and, for TEAM, live Team members.
- Removing a participant also removes their read position.
- Ownership transfer updates `ChatChannel.ownerId`, promotes the successor to
  `ADMIN` and demotes the previous owner to `MEMBER` in one transaction.
- Visibility and Team scope are immutable in V1 because changing either would
  silently invalidate membership.
- Archiving is not exposed: the CONNECT-B1 schema has no archive column and no
  migration may be added in this stage.

---

## 12. Notification boundary

`resolvePublicReference` now resolves `CHAT_CONVERSATION` to the conversation
public UUID. No notification is created by CONNECT-B2: notification policy was
not approved for this stage, and inventing a type for every channel message
would contradict the "important events only" rule. Delivery is a mandatory
CONNECT-B3/B4 follow-up, not a V1 feature removal.

---

## 13. Security invariants

- Viewer identity comes from the session only.
- Active-account status is enforced on every protected route.
- Authorization is always a server-side predicate; discovery is separate from
  read access.
- Team access is re-evaluated from the database on every request, so a Team
  transfer takes effect immediately.
- Super Admin has no implicit access to private channels or unrelated DMs.
- Only public UUIDs are exposed.
- Message bodies, tokens and session material are never logged.
- Transactions do not publish events or notifications before commit (nothing is
  published in B2).
- The global throttler guard already applies; B2 adds no new distributed scope
  because `ApiRateLimitScope` is a database enum and adding values would require
  a migration outside this stage's contract.

---

## 14. Verification

Run locally against disposable PostgreSQL 18 clusters created from empty and
deleted afterwards. The shared Neon database was never contacted and no
environment file was changed.

| Gate                                | Command                             | Result                           |
| ----------------------------------- | ----------------------------------- | -------------------------------- |
| Prisma schema                       | `pnpm prisma:validate`              | pass                             |
| TypeScript                          | `pnpm typecheck`                    | pass                             |
| ESLint                              | `pnpm lint`                         | pass                             |
| Prettier                            | `pnpm format:check`                 | pass                             |
| Unit tests                          | `pnpm test:unit`                    | 115 suites / 1110 tests pass     |
| Build                               | `pnpm build`                        | pass                             |
| Migrations                          | `pnpm prisma:deploy` from empty     | 25/25 applied                    |
| Connect integration                 | `tests/integration/modules/connect` | 14/14 tests pass                 |
| Non-task integration, fresh DB      | all suites except `modules/tasks`   | 19/19 suites, 114/114 tests pass |
| Task integration, separate fresh DB | `tests/integration/modules/tasks`   | 19/20 suites, 168/169 tests pass |

The task module is run on its own freshly migrated database because several
pre-existing bulk-task tests count global users and are polluted by users left
by other suites when the whole repository shares one database. That is a
pre-existing isolation defect, reproducible without any Connect suite. The task
module's single failure is the known date-sensitive
`tests/integration/modules/tasks/team-responsibility.spec.ts:498` (expected 2,
received 3), which was neither modified nor used to justify a passing suite. A
combined full-suite run depends on Jest's failure-first ordering and can show
additional count-based task failures; the split runs above are the reproducible
evidence.

The Connect integration suite covers concurrent DM creation, consecutive
sequences under concurrent sends, retried `clientMessageId`, forced rollback of
the sequence allocation, cross-Team DM denial, Team-transfer access revocation,
channel creation atomicity, ownership transfer, private-channel isolation,
unread sender exclusion, sequential and concurrent read positions, invalid
cursors and concurrent reactions.

---

## 15. Residual risks and open decisions

1. **Participant exactness stays a transaction invariant.** A DIRECT
   conversation always gets exactly two participants and a channel exactly one
   channel row through the creation transaction, but the database cannot prove
   "parent has a required child". Any future writer must reuse these services.
2. **Team membership synchronization is read-time only.** A Team transfer
   revokes access immediately because the read gate checks live membership, but
   stale `chat_participant` and `chat_read_position` rows remain until
   CONNECT-B3 synchronizes them. They grant nothing because the gate rejects
   them.
3. **A removed Team channel owner is locked out.** If the owner loses Team
   membership they cannot read the channel and therefore cannot transfer
   ownership. Recovering ownership needs a Team-admin action, which is not part
   of V1.
4. **No retention or deletion.** Messages, reactions and read positions are
   immutable; there is no delete endpoint and no retention job. The owner must
   decide retention before one is added.
5. **No notification delivery.** See section 12.
6. **No message editing or attachments.** Deliberately out of V1.
7. **Rate limiting relies on the global throttler.** A per-Connect distributed
   scope needs a new enum value and migration.
8. **Unread excludes only the viewer's own messages.** If soft deletion is
   introduced, `chat-unread.helper.ts` must also exclude deleted rows.
9. **Open product decisions:** notification scope, retention, AI summary quota,
   presence visibility beyond `EVERYONE`/`NOBODY`, and a persistent CI test
   database.

---

## 16. Recommended CONNECT-B3 plan

1. Decide the real-time deployment target (long-lived Node host vs serverless)
   before designing the gateway.
2. Add the authenticated Socket.IO gateway: join rooms only after
   `ChatAccessService` authorizes the conversation; re-check Team eligibility on
   connect and on Team transfer.
3. Publish `message.created`, `message.reaction`, `read.position` and
   `conversation.created` only after commit (outbox or post-commit hook).
4. Keep live ONLINE/AWAY/OFFLINE out of PostgreSQL; use an in-memory or Redis
   presence store and persist only explicit `lastSeenAt` transitions.
5. Synchronize `chat_participant`/`chat_read_position` with `TeamMember`
   changes so a revoked member does not keep a stale row.
6. Implement the approved notification policy as its own scoped change.
7. Add real-time integration tests (two clients, reconnect, revoked access) and
   keep the REST cursor contract unchanged.
