# CONNECT-B1 Handoff — Connect Database Foundation

Status: implemented locally, **uncommitted**, awaiting owner review.
Scope: Prisma schema and append-only migrations only. No controller, service,
gateway, AI call, notification wiring or frontend surface exists yet.
Baseline: branch `Global-Task-Creation-Issue`, HEAD `99cccb5`. Working tree was
clean before this batch.

## 1. Models and enums

Seven tables, all new:

| Prisma model       | Table                | Purpose                                                           |
| ------------------ | -------------------- | ----------------------------------------------------------------- |
| `ChatConversation` | `chat_conversation`  | DM or channel container, per-conversation sequence, last activity |
| `ChatChannel`      | `chat_channel`       | Channel metadata: visibility, Team binding, owner                 |
| `ChatParticipant`  | `chat_participant`   | Explicit membership and channel administration role               |
| `ChatMessage`      | `chat_message`       | Persistent ordered message text and idempotency key               |
| `ChatReaction`     | `chat_reaction`      | Emoji reaction per message/user                                   |
| `ChatReadPosition` | `chat_read_position` | Per-user read cursor and read receipt                             |
| `ChatPresence`     | `chat_presence`      | Durable last-seen metadata and visibility preference              |

Four enums were added to `prisma/schema/enums.prisma` (the repository's central
enum file):

- `ChatConversationType` — `DIRECT`, `CHANNEL`
- `ChatChannelVisibility` — `ORGANIZATION`, `TEAM`, `PRIVATE`
- `ChatParticipantRole` — `ADMIN`, `MEMBER`
- `ChatPresenceVisibility` — `EVERYONE`, `NOBODY`

`prisma/schema/chat.prisma` holds the models. `User` and `Team` gained
source-only relation fields only; no column was added to either table.

## 2. Corrections to the CONNECT-A0 proposal

1. **DM pair uniqueness.** A0 proposed a `directKey` string. B1 instead stores
   the two endpoint user ids as nullable foreign keys and relies on a
   SQL-only unique expression index over `LEAST(...)`/`GREATEST(...)`. The
   database now guarantees that a pair cannot produce two DMs, regardless of
   insertion order, and both endpoints must exist in `user`. A CHECK constraint
   forces both endpoints for `DIRECT` and neither for `CHANNEL`.
2. **Channel ↔ conversation consistency.** A0 proposed a plain one-to-one FK.
   B1 adds a composite FK `(conversationId, conversationType) → (id, type)` plus
   `CHECK (conversationType = 'CHANNEL')`. A channel row can therefore only
   reference a `CHANNEL` conversation, and a `DIRECT` conversation cannot gain a
   channel. The reverse direction ("a `CHANNEL` conversation owns exactly one
   channel row") is still a transaction invariant, because a FK cannot prove
   that a parent has a child.
3. **Message sequencing.** A0 proposed a globally auto-incremented `BigInt`.
   B1 uses a per-conversation `sequenceCounter` advanced under the conversation
   row lock (section 5).
4. **Team relationship.** A0 suggested `ON DELETE SET NULL`, which would leave a
   `TEAM` channel without a Team and violate the visibility CHECK. B1 uses
   `ON DELETE RESTRICT`. Team lifecycle is unchanged; Operix has no Team delete
   endpoint today.
5. **Channel identity.** A0 left the public identifier ambiguous. B1 defines
   `ChatConversation.public_id` as the single public identifier for DMs and
   channels. `ChatChannel` has no separate public id, and no internal CUID is
   exposed.
6. **Presence.** A0's presence table mixed live state with durable metadata. B1
   stores only `lastSeenAt` and `visibility`; `ONLINE`/`AWAY`/`OFFLINE` stay in
   the CONNECT-B3 presence service and are never written per heartbeat.
7. **Search.** The index configuration is explicit (`simple`) so the future
   query expression can match it exactly (section 8).

## 3. Public identifier and JSON contract

| Object       | Public identifier            | Notes                                             |
| ------------ | ---------------------------- | ------------------------------------------------- |
| Conversation | `ChatConversation.public_id` | UUID; used for DMs and channels alike             |
| Channel      | same conversation public id  | Channel lookup joins on the internal conversation |
| Message      | `ChatMessage.public_id`      | UUID; never the internal cuid                     |
| User / Team  | existing `public_id`         | Unchanged                                         |

- `sequence`, `sequenceCounter` and `lastReadSequence` are `BIGINT`. Every
  external JSON payload must serialize them as **strings**; `JSON.stringify`
  throws on `BigInt`.
- Notification integration will reuse the existing `Notification` table with
  `targetType = 'CONVERSATION'` and `targetPublicId` = conversation UUID. B2
  adds the `CHAT_CONVERSATION` public-reference resolver; B1 does not touch
  notification code.

## 4. Guarantee layers

### Database-enforced

- Primary keys: `chat_participant(conversationId, userId)`,
  `chat_reaction(messageId, userId, emoji)`,
  `chat_read_position(conversationId, userId)`, `chat_presence(userId)`.
- Unique: conversation `public_id`; `(id, type)` (needed by the composite FK);
  order-independent DM pair; channel `conversationId` and
  `(conversationId, conversationType)`; message `public_id`,
  `(conversationId, sequence)` and `(authorId, clientMessageId)`.
- Foreign keys and their delete behavior:
  - conversation → user (both DM endpoints): `RESTRICT`
  - channel → conversation (composite): `CASCADE`
  - channel → team: `RESTRICT`
  - channel → owner user: `RESTRICT`
  - participant → conversation / user: `CASCADE`
  - message → conversation: `CASCADE`; message → author: `RESTRICT`
  - reaction → message / user: `CASCADE`
  - read position → conversation / user: `CASCADE`
  - presence → user: `CASCADE`
- CHECK constraints: DM endpoint shape, `sequenceCounter >= 0`, channel
  `conversationType = 'CHANNEL'`, channel visibility/team consistency, channel
  name and description bounds, message body bounds, `sequence > 0`, client
  message id bounds, reaction emoji bounds, `lastReadSequence >= 0`.

### Transactionally enforced (CONNECT-B2)

- A `DIRECT` conversation is created with exactly two distinct participants that
  match its two endpoint columns, in one transaction.
- A `CHANNEL` conversation is created together with exactly one channel row and
  its owner participant row, in one transaction.
- The channel owner is always a participant; ownership transfer updates
  `ownerId` and participant roles atomically.
- Channel creation validates that a `TEAM` channel's owner is eligible for that
  Team and that the Team exists.
- Read positions only move forward (section 6).
- Team membership changes revoke or add channel participation in the same
  transaction that mutates `TeamMember` (B2 integration point).
- Every message author, reactor and read-position owner is a participant of the
  conversation at the time of the write; this is an authorization check, not a
  row constraint.

### Service-enforced (CONNECT-B2 and later)

- DM eligibility policy (Super Admin, Admin, Member routing rules).
- Channel discoverability versus read authorization.
- Role-based channel administration.
- Presence visibility filtering for last-seen.
- Search and AI-summary authorization.

No deferred constraint trigger was added. A trigger could prove "exactly two
participants" at commit time, but it would add hidden write-path behaviour and a
second failure mode for every conversation insert; the transaction plus a
dedicated integration test is cheaper and observable. This is recorded as a
deliberate decision, not an oversight.

## 5. Message ordering and concurrency invariant

**Invariant.** For any two committed messages of the same conversation, the
message with the larger `sequence` is the one that committed later. A
later-committing message can never carry a smaller sequence than a message a
client has already observed.

**Send protocol (B2).** Inside one transaction:

```sql
UPDATE "chat_conversation"
SET "sequenceCounter" = "sequenceCounter" + 1,
    "lastMessageAt" = CURRENT_TIMESTAMP,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE id = $1
RETURNING "sequenceCounter";

INSERT INTO "chat_message"
  (id, public_id, "conversationId", sequence, "authorId", body, "clientMessageId", "createdAt")
VALUES ($2, gen_random_uuid(), $1, $3, $4, $5, $6, CURRENT_TIMESTAMP);
```

Why it holds: the `UPDATE` takes a row-level lock on the conversation. A
concurrent send to the same conversation blocks before it can read or advance
the counter, so counter allocation is serialized. `READ COMMITTED` re-evaluates
the row after the lock is released, so the second sender always sees the
committed counter. Allocation order therefore equals lock/commit order for these
transactions, and the unique `(conversationId, sequence)` index makes a
duplicate allocation impossible even if a future code path bypasses the lock.
Messages in different conversations do not contend.

Rollback of a send also rolls back the counter increment, which is safe: the
sequence value was never committed, so no client can hold a cursor for it.

Recorded demonstration on a disposable database: sender A held the transaction
open for two seconds and committed sequence 1; sender B started 600 ms later,
blocked on the row lock, and committed sequence 2 with `sequenceCounter = 2`.

**B2 enforcement points.**

- Only one write path may allocate sequences; it must not insert a message
  outside this protocol.
- `clientMessageId` is per-author idempotency. A retry that hits the unique
  `(authorId, clientMessageId)` constraint returns the existing message instead
  of allocating another sequence.
- History cursors use `sequence` (string) only:
  `WHERE "conversationId" = $1 AND sequence < $2 ORDER BY sequence DESC LIMIT $3`.
- Read positions advance with one atomic statement:
  `UPDATE ... SET "lastReadSequence" = GREATEST("lastReadSequence", $3)`, never a
  read-then-write. Unread count is derived from
  `sequenceCounter - lastReadSequence` (B2 decides whether own messages are
  excluded by a count query); no denormalized unread counter is stored.

## 6. Channel and Team integrity

- `TEAM` channels require `teamId`; `ORGANIZATION` and `PRIVATE` channels forbid
  it. Enforced by CHECK.
- Team channel access is based on the current `TeamMember` relationship. B2
  materializes participant rows for Team channels and re-checks live Team
  membership on read, so a transferred or removed Member loses history access
  without waiting for a cleanup job.
- `PRIVATE` channels are invitation-only: readability requires a participant
  row. Discovering a channel never grants history access.
- `ORGANIZATION` channels are discoverable to eligible active users; reading
  requires joining (participant row).
- Ownership is `ChatChannel.ownerId` (single source). Participant `ADMIN` /
  `MEMBER` roles express channel administration; the owner is also a
  participant. Ownership transfer is a transaction invariant tested in B2.
- `ON DELETE RESTRICT` on `teamId` means a future Team deletion must first
  delete or reassign its channels. No Team lifecycle code was changed in B1.

## 7. Presence

- Account lifecycle (`User.status`: `ACTIVE`/`INACTIVE`/`SUSPENDED`) is separate
  from communication presence (`ONLINE`/`AWAY`/`OFFLINE`).
- `chat_presence` stores one row per user: `visibility` (`EVERYONE`/`NOBODY`)
  and nullable `lastSeenAt`.
- B3 keeps live connection state in a presence service (Redis or a single
  long-lived Node process). On the last device disconnect it flushes
  `lastSeenAt`; it must aggregate writes so a heartbeat never writes to
  PostgreSQL. Multi-device presence is a set of connections per user, not
  multiple database rows, and no session or socket identifier is stored.
- The DB shape works for both a single-instance and a multi-instance B3, so the
  unresolved deployment target does not block B1.

## 8. Search foundation

Migration `20261213091000_connect_search` creates:

```sql
CREATE INDEX "chat_message_body_fts_idx"
ON "chat_message"
USING GIN (to_tsvector('simple', "body"));
```

The CONNECT-B4 query must use exactly:

```sql
WHERE to_tsvector('simple', "body") @@ websearch_to_tsquery('simple', $1)
```

`simple` avoids English stemming/stop words because Operix content is
multi-language. Changing it requires a new migration that rebuilds the index.
Authorization is applied by joining `chat_participant` (and the live Team
relationship for Team channels) in the same query; the GIN index narrows
candidate messages, it does not grant access.

Authorized AI summaries use the same `(conversationId, sequence)` range scan; no
summary table is created and no summary is persisted.

## 9. Migrations

| Migration                       | Contents                                                    |
| ------------------------------- | ----------------------------------------------------------- |
| `20261213090000_connect_core`   | 4 enums, 7 tables, 14 FKs, 21 indexes, 11 CHECK constraints |
| `20261213091000_connect_search` | GIN full-text expression index                              |

Both are additive and appended after the latest existing migration
(`20261206090000_add_task_backed_kpi_workspace`). No historical migration was
renamed, reordered or edited. No backfill is needed because every Connect table
is new. No existing table column or index is altered.

The core migration was generated with `prisma migrate diff` against a database
holding only the 23 pre-Connect migrations, then extended with the expression
index and CHECK constraints that Prisma cannot model. `prisma migrate diff`
reports an empty diff after applying both migrations, so Prisma sees no drift
(the expression index and CHECKs are intentionally outside its model; a future
`prisma migrate dev` must not be used to "clean" them up).

### Rollback

`prisma migrate deploy` is forward-only. If the batch must be rolled back before
any Connect data exists:

```sql
DROP INDEX IF EXISTS "chat_message_body_fts_idx";
DROP TABLE IF EXISTS "chat_reaction";
DROP TABLE IF EXISTS "chat_read_position";
DROP TABLE IF EXISTS "chat_message";
DROP TABLE IF EXISTS "chat_participant";
DROP TABLE IF EXISTS "chat_channel";
DROP TABLE IF EXISTS "chat_conversation";
DROP TABLE IF EXISTS "chat_presence";
DROP TYPE IF EXISTS "ChatPresenceVisibility";
DROP TYPE IF EXISTS "ChatParticipantRole";
DROP TYPE IF EXISTS "ChatChannelVisibility";
DROP TYPE IF EXISTS "ChatConversationType";
```

Delete the two migration rows from `_prisma_migrations` only as part of that
manual rollback. Once messages exist, rollback destroys data and requires a
backup plus owner approval.

## 10. Verification evidence

Executed on an isolated disposable PostgreSQL 18 cluster at
`localhost:55432`, database `operix_connect_b1`. The shared Neon database was
never contacted; `DATABASE_URL` for test runs pointed at a separate empty local
database so the disposable preflight passed without exposing shared data.

| Gate                                           | Result                                                  |
| ---------------------------------------------- | ------------------------------------------------------- |
| `prisma validate`                              | pass                                                    |
| `prisma generate`                              | pass                                                    |
| `tsc --noEmit`                                 | pass                                                    |
| `eslint`                                       | pass                                                    |
| `prettier --check`                             | pass                                                    |
| unit tests                                     | 109 suites / 1076 tests pass                            |
| `nest build`                                   | pass                                                    |
| all 25 migrations applied to an empty database | pass                                                    |
| `prisma migrate status`                        | up to date                                              |
| `prisma migrate diff` (database → schema)      | empty                                                   |
| 7-table / 21-index / 11-CHECK inventory        | verified via `pg_tables`, `pg_indexes`, `pg_constraint` |
| unique, CHECK, FK and cascade assertions       | pass                                                    |
| FTS query match                                | pass                                                    |
| concurrent send demonstration                  | A = 1, B = 2, counter = 2                               |
| integration tests                              | 37/38 suites, 268/269 tests pass                        |

The one integration failure (`team-responsibility.spec.ts:498`, expected 2
tasks, received 3) is pre-existing and **not** caused by this batch: the same
test fails identically on a database containing only the 23 pre-Connect
migrations. The test calls reconciliation with the real current date while its
fixture is anchored to October 2026; once the clock passes the next occurrence,
a second serialized reconciliation legitimately generates another occurrence.
It is recorded here rather than edited because fixing an unrelated, date-bound
test is outside CONNECT-B1.

## 11. Risks

1. **Send protocol is a code contract.** The database cannot prove that every
   future writer advances `sequenceCounter` first. B2 must keep a single send
   path and test concurrent sends plus rollback.
2. **Participant exactness is transactional.** A bug in the B2 creation
   transaction could create a DM with one or three participants; there is no
   database trigger to stop it. B2 requires integration tests for duplicate DM
   creation and participant counts.
3. **Team channel membership synchronization.** A transfer that only deletes
   `TeamMember` rows would leave stale participant rows. B2 read checks must
   include live Team membership, and the mutation hooks must clean up.
4. **`RESTRICT` on user/team deletes.** Adding these FKs registers referential
   triggers on `user` and `team`; a future account/Team deletion workflow must
   handle Connect rows explicitly. No delete path exists today.
5. **Search configuration is a product choice.** `simple` favors mixed-language
   recall over stemming. Changing it later requires an index rebuild.
6. **Prisma does not model the expression indexes and CHECK constraints.** They
   are authoritative and verified, but `prisma migrate dev`/`db push` must not
   be used to regenerate schema for this area; append a migration instead.
7. **Presence write amplification is pending B3.** The schema does not accept
   per-heartbeat writes by design; B3 must implement aggregation.

## 12. Open owner decisions

- Deployment target for real-time (long-lived Node host versus Vercel Functions);
  blocks B3, not B1.
- Final DM eligibility policy (the A0 proposal is not approved).
- Which roles may create each channel visibility, and whether Organization
  channels are auto-joined or join-on-demand.
- Notification scope (DMs and mentions only, or every channel message).
- Data retention for messages, reactions and read receipts.
- AI summary quota and whether summaries may be cached per message range.
- Presence visibility options beyond `EVERYONE`/`NOBODY`.
- Test database provisioning for CI (`TEST_DATABASE_URL` remains unset in this
  workspace).

## 13. CONNECT-B2 plan (requires separate authorization)

1. Add a schema test suite that asserts the Connect models, enums, constraints
   and indexes exist, and keep the disposable-database preflight mandatory.
2. Implement `ConnectModule` with thin controllers and services:
   conversation creation (DM + channel), participant management, message send,
   history cursor, reactions, read positions, presence preference.
3. Implement the send path exactly as section 5, including idempotent retry and
   JSON string serialization for sequences.
4. Add public-reference resolution for `CHAT_CONVERSATION`, Connect error codes
   and public-id validation fields, without widening existing notification
   behaviour.
5. Enforce DM eligibility, channel discoverability and live Team membership on
   every read and mutation.
6. Add integration tests for: concurrent sends to one conversation, duplicate DM
   creation, participant count invariants, channel creation with owner,
   ownership transfer, Team transfer revocation, read-position monotonicity,
   reaction uniqueness, and unauthorized history access.
7. Re-run the full verification pipeline and update this handoff.
