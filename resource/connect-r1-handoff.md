# CONNECT-R1 — Team-channel ownership, lifecycle and authorization hardening

**Status:** implemented locally, uncommitted, awaiting owner review. No Git write,
no shared-database write, no migration.
**Baseline:** `Global-Task-Creation-Issue`, HEAD `53884a0` (CONNECT-AI1).
**Scope:** correct the Team-channel ownership defects recorded by CONNECT-B2,
B3 and B4 without redesigning Connect, changing Direct Message/channel policy,
or introducing a new privilege.

---

## 1. Baseline and files

### Verified baseline

```text
branch            Global-Task-Creation-Issue
HEAD              53884a0  (CONNECT-AI1)
CONNECT-N1        a35efad
working tree      clean before this stage
migrations        25 (unchanged)
```

### Modified

```text
src/modules/connect/chat-channel.service.ts
src/modules/connect/connect-policy.ts
src/modules/connect/connect.constant.ts
src/modules/connect/connect.interface.ts
tests/unit/connect/connect-policy.spec.ts
```

### Created

```text
tests/unit/connect/chat-channel.service.spec.ts
tests/integration/modules/connect/ownership.spec.ts
resource/connect-r1-handoff.md
```

### Documentation updated

```text
resource/stage-a-handoff.md       section 20
resource/stage-a-risk-signoff.md  CONNECT-R1 notes
resource/PRD.md                   section 39.3
```

No Prisma model, migration, dependency, frontend, gateway, notification or AI
code was touched. `ChatAccessService` and the read gate are unchanged.

---

## 2. Reproduction of the original defects

Reproduced against a throwaway PostgreSQL 18.1 database running the current
unmodified code before any edit. The temporary reproduction spec was deleted
after the evidence was recorded.

### Case A — Super Admin Team-channel creation

Observed:

1. `createChannel` ran the creation transaction to completion: conversation,
   `chat_channel`, owner participant and owner read position were committed with
   `ownerId = <Super Admin>`.
2. The response path then called `loadDetail` → `loadReadableConversation`.
3. The Super Admin is neither the Team Admin nor a Team member, so the live Team
   gate threw `404 CONNECT_CONVERSATION_NOT_FOUND`.
4. The caller therefore saw a failure for a channel that existed.
5. The created owner could never read the channel (`getChannel` → 404), could
   never transfer ownership (same read gate), and the Team's actual Admin had no
   participant row and was not the owner, so `updateChannel` also returned 404.

Result: an inaccessible, unmanageable channel committed by a failed-looking
request. A retry would create a duplicate channel.

### Case B/C — Team Admin reassignment and Member transfer

Observed with an owned TEAM channel:

1. The owner transferred ownership to a Member.
2. That Member was transferred to another Team.
3. The Member/owner then received `404 CONNECT_CONVERSATION_NOT_FOUND` for reads
   and sends; the historical participant row survived but granted nothing.
4. The Team's Admin was only a `MEMBER` participant, so `updateChannel` returned
   `403 CONNECT_CHANNEL_ADMIN_REQUIRED`.
5. A newly appointed Team Admin had no participant row at all, so the read gate
   returned `404` before management authorization could even be evaluated
   (Case D).

This is the behavior CONNECT-B2 §15.3 and CONNECT-B3 §11 recorded. It is
unchanged in CONNECT-R1 because the recovery permission is not approved.

---

## 3. Existing versus corrected ownership behavior

| Situation                                       | Before                             | After                                                   |
| ----------------------------------------------- | ---------------------------------- | ------------------------------------------------------- |
| ADMIN creates TEAM channel                      | Owner = creator, participant ADMIN | Unchanged                                               |
| SUPER_ADMIN creates TEAM channel                | Owner = creator, then response 404 | Owner = current Team Admin; creator has no participant  |
| SUPER_ADMIN is also the Team Admin              | Owner = creator                    | Unchanged (owner is Team-eligible)                      |
| Team Admin is not ACTIVE (Super Admin creation) | Channel committed, owner invalid   | `409 CONNECT_CHANNEL_TEAM_ADMIN_UNAVAILABLE`, no writes |
| Team channel ownership transfer                 | Owner-only, transaction            | Unchanged                                               |
| Owner loses Team eligibility                    | Fail closed, no recovery           | Unchanged, documented (no new permission)               |
| Team Admin reassignment                         | Owner untouched, may orphan        | Unchanged, documented (no new permission)               |
| PRIVATE / ORGANIZATION channel creation         | Owner = creator                    | Unchanged                                               |

The Super Admin is never added as a participant, never receives message access,
and cannot self-join the TEAM channel (`409 CONNECT_CHANNEL_NOT_JOINABLE`).
Discovery remains separate from read access.

### One truthful response adjustment

`ChatChannelDetailResponse.viewerRole` is now `ChatParticipantRole | null`.
`null` appears only in the create response of a Super Admin-created TEAM channel,
where the caller is genuinely not a participant. The channel-list contract
(`ChatChannelListItemResponse`) already used a nullable `viewerRole` for the same
reason. No public UUID, field name or identifier semantics changed.

---

## 4. Permission decision requiring owner approval

No new privilege was introduced. The following exact operation is **proposed and
not implemented**, because CONNECT-B3 §11 recorded it as an unapproved product
decision:

```text
Proposed permission: recover orphaned TEAM-channel ownership

Allowed actor:
  the Team's current ACTIVE administrator (Team.adminId), not merely any
  Team member and not a Super Admin acting globally

Scope:
  TEAM-visibility channels of that Team only

Condition:
  the recorded ChatChannel.ownerId is not live Team-eligible, so the existing
  owner cannot read or transfer the channel

Effect:
  set ChatChannel.ownerId to the actor (or an explicitly named eligible
  Team Admin), make that user the ADMIN participant, demote the previous owner
  to MEMBER, and write one Activity entry with the previous/new owner public
  UUIDs

Explicitly denied:
  message content, message history, search, new participants, PRIVATE channels,
  Direct Messages, Super Admin global recovery
```

Until the owner approves this permission, orphaned TEAM-channel ownership stays a
documented limitation and the read gate continues to fail closed. This stage
deliberately stops that policy-dependent portion rather than inventing it.

---

## 5. Transaction and creation design

`ChatChannelService.createChannel`:

1. Resolve the Team by public UUID (`404` when missing).
2. Reuse `canCreateChannel` for creation authority.
3. Resolve the operational owner:
   - non-TEAM channel → the creator;
   - TEAM channel created by ADMIN → the creator (already validated as the
     Team's administrator);
   - TEAM channel created by SUPER_ADMIN → `Team.adminId`, unless the Super Admin
     is that administrator; refuse when the Team Admin is not `ACTIVE`.
4. One transaction writes:
   - `chat_conversation` (`CHANNEL`);
   - `chat_channel` with `ownerId = operational owner`;
   - the owner's `chat_participant` row (`ADMIN`);
   - the owner's `chat_read_position` at 0.
5. Commit, then publish `conversation:updated {available:true}` to the owner only.
6. Build the create response from the committed rows, so the response never
   depends on the creator's read grant.

The owner is always a participant, so a successful creation always has somebody
who can manage it. Validation failures happen before the transaction; a failed
insert rolls the whole transaction back and publishes nothing. No schema change
or extra migration is required.

---

## 6. Team-transfer and Admin-reassignment behavior

Inspected and left unchanged:

- `TeamService.reassignTeamAdmin` updates `Team.adminId` in a serializable
  transaction, writes Activity, notifies the new Admin and, after commit, evicts
  the previous Admin from that Team's channel subscriptions.
- `TeamService.transferMember` deletes and recreates the `TeamMember` row, writes
  Activity/Notification, then evicts the member from the previous Team's channels.
- `TeamService.assignMember` adds membership.
- Channel `removeParticipant`/`leaveChannel` delete participant and read-position
  rows and evict sockets.
- Admin/Member status changes (`user-management`) revoke every socket of the
  affected user.

The read gate already re-checks live Team eligibility on every REST request, so a
Team transfer removes channel access immediately even while the stale participant
row remains. This stage did not add automatic ownership reassignment, because
that would grant the new Team Admin management authority over channels they did
not own — a privilege the approved policy does not define.

---

## 7. Real-time revocation results

No gateway or publisher code changed.

- `tests/integration/modules/connect/realtime.spec.ts` still passes: after a Team
  transfer the revoked member receives `conversation:updated {available:false}`,
  is removed from the room, and receives no later message.
- Creation now publishes access to the operational owner instead of the creator.
  The unit and integration suites assert the owner is the only recipient.
- Eviction remains **single-instance**. This stage did not add Redis or a shared
  bus and does not claim cross-instance security.

---

## 8. Security and regression outcomes

Commands and results (disposable PostgreSQL 18.1, databases deleted afterwards;
shared Neon and `.env.test.local` never contacted):

| Gate                                    | Result                                      |
| --------------------------------------- | ------------------------------------------- |
| `pnpm prisma:validate`                  | pass                                        |
| `pnpm typecheck`                        | pass                                        |
| `pnpm lint`                             | pass (0 errors)                             |
| `pnpm format:check`                     | pass                                        |
| `pnpm test:unit`                        | 136 suites / 1312 tests pass                |
| Connect integration (`modules/connect`) | 6 suites / 84 tests pass                    |
| Non-task integration, fresh DB          | 24 suites / 184 tests pass                  |
| Task integration, separate DB           | 19/20 suites, 168/169 (known failure below) |
| `pnpm build`                            | pass                                        |
| `git diff --check`                      | clean                                       |
| Migrations                              | 25, unchanged                               |

Required scenarios covered by `tests/integration/modules/connect/ownership.spec.ts`:

1. Super Admin creates a TEAM channel.
2. The channel has a valid operational owner (the Team Admin).
3. The Super Admin receives no message access and cannot self-join.
4. The Team Admin can read and manage the channel.
5. An unrelated Team Admin cannot manage it (`404`).
6. Ownership after Team reassignment: unchanged and documented; the unapproved
   recovery path does not exist (no test pretends it does).
7. Team transfer removes channel read/send access immediately.
8. Private/Organization authorization remains unchanged.
9. Concurrent Super Admin creations each get an independent, valid owner.
10. A rejected creation leaves no conversation/channel/participant rows.
11. Real-time suites remain green.
12. Direct Message, search, notification and AI summary suites remain green.

Known pre-existing failure, not caused by this stage and not modified:

```text
tests/integration/modules/tasks/team-responsibility.spec.ts:498
Expected: 2
Received: 3
```

---

## 9. Residual limitations

1. **Orphaned TEAM-channel ownership is not recoverable.** The operation in
   section 4 still needs owner approval. Until then, an owner who loses Team
   eligibility leaves a channel that only a new owner could manage, and no
   endpoint can appoint one.
2. **Team Admin reassignment does not transfer channel ownership.** The new Team
   Admin gains no channel authority unless they are already an `ADMIN`
   participant. That is intentional: the approved policy separates Team
   administration from channel administration.
3. **Stale membership rows are retained.** `chat_participant` and
   `chat_read_position` rows for a transferred member remain until a retention
   decision exists; they grant nothing because the read gate checks live Team
   eligibility. This is the CONNECT-B3/B4 decision, unchanged.
4. **The Super Admin cannot re-open a Team channel they created.** This is the
   direct consequence of "no implicit message access". The create response is the
   only description they receive.
5. **Revocation is single-instance.** Cross-instance eviction still needs a shared
   bus or adapter, which this stage was not allowed to add.
6. **Creation has no idempotency key.** A Super Admin whose network drops after
   commit can retry and create a second channel; the old post-commit 404 is gone,
   but creation was never idempotent.
7. **Verification used a disposable local cluster.** Unit and integration suites
   ran against throwaway PostgreSQL 18.1 databases on `localhost:55441`; they
   were stopped and deleted. The KPI/dashboard cross-suite isolation defect on
   reused databases was not exercised by the fresh-database run.

---

## 10. Commit message (proposed, owner applies)

```text
fix(connect): keep Team channels owned by eligible Team administrators

CONNECT-R1 corrects the Team-channel ownership defects carried from
CONNECT-B2/B3/B4 without introducing a new privilege.

- A Super Admin may still create a TEAM channel, but the Team's current
  administrator becomes the operational owner; the creator gains no
  participant row and no message access.
- Creation is refused with 409 CONNECT_CHANNEL_TEAM_ADMIN_UNAVAILABLE when
  the Team administrator is not ACTIVE, so a committed channel can never be
  unmanageable.
- The create response reports viewerRole: null for a non-participant creator,
  matching the existing channel-list contract.
- Ownership/Team transfer behavior is unchanged and still fails closed.
  Recovery of orphaned ownership remains an unapproved permission and is
  documented, not implemented.

No schema, migration, dependency, frontend, notification, AI or real-time
redesign change.
```

---

## 11. Recommended CONNECT-F1 handoff

1. Obtain an explicit product decision on the recovery permission in section 4
   before any code is written for it.
2. Decide a retention policy for stale `chat_participant` /
   `chat_read_position` rows after Team transfer.
3. Decide whether Team Admin reassignment should offer (not silently perform)
   channel ownership transfer to the new Admin.
4. Build the Connect frontend against the record: a non-participant creator of a
   TEAM channel must see an informational result, not a message view, and
   `viewerRole: null` must be handled.
5. Keep the existing DM, channel, search, notification and AI summary suites as
   the regression gate for any future Connect authorization change.
