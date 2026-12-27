# Stage A Handoff — Architecture, Authorization and Verification

Status: Stage A complete (eight batches implemented, verified and accepted).
Scope: description of the shipped behavior only. No secrets, hostnames or
credentials appear in this document.

Product principle: `Work -> Activity -> Data -> Analytics -> Decision`.

Request pipeline: `Route / Module -> Controller -> Service -> Prisma -> PostgreSQL`.
Controllers stay thin; services own authorization scope, state transitions,
transactions and persistence. Backend authorization is mandatory on every route.

## 1. Completed Stage A batches

| Batch | Theme                                 | Core outcome                                                                                                                                                                                                               |
| ----- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1    | Recurrence read privacy               | A Team-bound recurrence series is readable only through the viewer's current Team relationship; a GLOBAL series only by its current default responsible. `createdById` and a historical default responsible grant nothing. |
| A2.1  | Runtime Team responsibility           | Attachment, recurrence, bulk and edit paths resolve administrative authority from the current `Team.adminId`; one shared policy (`task-mutation-authority.policy.ts`) replaces per-service copies.                         |
| A2.2  | Historical import safety              | Preview, execute and error-report are `SUPER_ADMIN` only, verify before commit, require explicit cross-Team acknowledgement, and record allowlisted Activity metadata.                                                     |
| A3    | Team Admin mutation authority         | A Team-bound Task belongs to the Admin who currently administers that Team; a Teamless Task keeps the creator rule; `MEMBER` gets no administrative authority.                                                             |
| A3-R1 | Reviewer transfer security            | Review authority follows current `Team.adminId`; `Task.reviewerUserId` is attribution only, so a former Team Admin loses review access immediately.                                                                        |
| A4    | Frontend authority parity             | Frontend management controls and the assignee picker mirror the backend rule; the Member list accepts an optional Team filter.                                                                                             |
| A-F1  | AI assignment candidate eligibility   | AI recommendations for a Team-bound Task are restricted to current Members of that Task's Team, before ranking and the candidate cap.                                                                                      |
| A-S1  | Member update authorization hardening | Member profile updates authorize against the live Team relationship inside a serializable transaction, not against the request-start Team snapshot.                                                                        |

## 2. Authorization model

Roles are only `SUPER_ADMIN`, `ADMIN` (business label Admin) and `MEMBER`
(business label Member / Staff).

- `SUPER_ADMIN` has organization-wide visibility and administration.
- `ADMIN` administers exactly the Teams whose `Team.adminId` equals their user id.
  That relation is the single source of Team authority; a historical creator or a
  historical reviewer never grants it.
- `MEMBER` sees and acts only on their own assigned work and their own Team context.

Invariant: read scope and write authority are separate decisions. Reads may use the
Team scope resolved for the request; every mutation re-resolves authority from live
data inside its own transaction.

## 3. Task types and Teamless compatibility

The [KPI workspace V1](kpi-workspace-v1.md) has an independent authorization
boundary: only Super Admins configure objectives and targets, Admin reads
follow current Team ownership, and Members retain their existing self view.

- Team-bound Task (`teamId != null`): mutation, review, attachment and AI
  recommendation authority all follow the current Team Admin.
- Teamless Task (`teamId == null`, scope GLOBAL or INDIVIDUAL): the creator rule and
  the named `reviewerUserId` are preserved exactly as before Stage A3; no new global
  permission was introduced.
- `SUPER_ADMIN` is not widened for Team review: because `Team.adminId` always
  references an `ADMIN`, a Super Admin holds Team review authority only through the
  Teamless named-reviewer path.

## 4. Assignment and AI recommendation eligibility

Manual assignment of a Team-bound Task requires an `ACTIVE` user with role `MEMBER`
whose current `TeamMember.teamId` equals the Task's Team; otherwise the API returns
`409 RESPONSIBLE_USER_NOT_ELIGIBLE`.

AI assignment recommendations apply the same fundamental eligibility: candidates are
`ACTIVE` Members inside the viewer's Member scope, further restricted to
`teamMembership.teamId = task.teamId` for a Team-bound Task, minus the currently
assigned responsible user. The predicate runs before scoring, sorting and the
20-candidate cap. A Teamless Task keeps the viewer-scope pool.

AI recommendations are advisory. Selecting one performs no assignment; the ordinary
Assign action remains the only mutation and it revalidates eligibility. The AI
boundary (provider, model, system instruction, prompt/context structure, JSON
schema, validator, temperature, token budget, retry/timeout, scoring) is frozen: any
change requires a new explicit authorization.

## 5. Reviewer-transfer security model

- Review authority for a Team-bound Task is `Team.adminId == viewer.userId` with
  role `ADMIN`, evaluated inside the review transaction.
- A former Team Admin receives the scoped not-found response, not a disclosure that
  the Submission exists.
- `Task.reviewer` / `reviewerUserId` remain historical attribution for display; they
  never grant access. Reviewer identity is not rewritten by a transfer.

## 6. Serializable Member-update authorization (A-S1)

`MemberService.updateMember` performs, inside one `runSerializableTransaction`:

1. resolve the Member with `publicId` **and** the live predicate
   `{ role: MEMBER, teamMembership: { team: { adminId: viewer.userId } } }`
   (`{ role: MEMBER }` for `SUPER_ADMIN`);
2. return `404 MEMBER_NOT_FOUND` when the live predicate fails;
3. update the profile and write the `MEMBER_UPDATED` Activity row in the same unit.

Guarantee: an update that overlaps a revocation may still commit, but only in a
serial order **before** the revocation; serializable isolation cannot produce the
reverse. `P2034` conflicts retry up to three times and then surface as
`409 CONCURRENT_MODIFICATION`.

Unchanged contracts: `403 FORBIDDEN` when an Admin sends `employeeId`,
`409 EMPLOYEE_ID_ALREADY_EXISTS` for the unique employee id, and the no-op path
(no write, no Activity, `updatedAt` untouched).

## 7. Historical Import safety contract

- Routes: `POST /api/v1/imports/members/{preview,error-report}`,
  `POST /api/v1/imports/members`, and the `historical-tasks` equivalents;
  all `SUPER_ADMIN` only.
- Import is verification-first: rows are re-read and compared before they are
  committed, and any mismatch aborts the whole transaction with
  `IMPORT_VERIFICATION_FAILED` rather than leaving partial data.
- Cross-Team historical rows require explicit acknowledgement
  (`acknowledgeCrossTeamHistory`).
- Activity metadata is allowlisted per action; the Member import payload contains a
  profile id and row counts only.
- Historical Import has **no user interface**: it is an API-only operator workflow.

## 8. Error contracts

| Situation                                                           | Response                                                                                            |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Task/Submission/Member outside the viewer's read scope              | `404` with the domain not-found code (`TASK_NOT_FOUND`, `SUBMISSION_NOT_FOUND`, `MEMBER_NOT_FOUND`) |
| Resource is readable but the viewer lacks mutation/review authority | `403 FORBIDDEN`                                                                                     |
| Ineligible responsible user for the Task                            | `409 RESPONSIBLE_USER_NOT_ELIGIBLE`                                                                 |
| Task responsibility locked by status                                | `409 INVALID_TASK_TRANSITION`                                                                       |
| Empty AI candidate pool                                             | `409 TASK_ASSIGNMENT_RECOMMENDATIONS_UNAVAILABLE` (no provider call)                                |
| Serialization retries exhausted                                     | `409 CONCURRENT_MODIFICATION`                                                                       |
| Duplicate employee id                                               | `409 EMPLOYEE_ID_ALREADY_EXISTS`                                                                    |

Ordering is part of the contract: invisible resources are masked as missing before
any authority check, so a foreign Team's resource is indistinguishable from an
absent one.

## 9. Verification baseline

| Gate                | Baseline                                                                 |
| ------------------- | ------------------------------------------------------------------------ |
| Backend unit        | 93 suites / 852 tests                                                    |
| Backend integration | 25 suites / 135 tests                                                    |
| Frontend            | 119 files / 686 tests                                                    |
| Prisma              | 22 migrations, applied from empty; no schema drift                       |
| Static              | `typecheck`, `lint`, `format:check`, `prisma validate`, `build` all pass |

Integration runs must use a dedicated disposable PostgreSQL instance with all 22
migrations applied; never a shared, staging or production database.

## 10. Release and deployment dependencies

- `pnpm install --frozen-lockfile` (lockfile is authoritative; no dependency drift).
- `pnpm build` runs `prisma generate` first, so a clean checkout builds without a
  pre-generated client; generation needs no database.
- `pnpm prisma:deploy` (`prisma migrate deploy`) is the production migration command.
- `pnpm start:prod` runs `node dist/src/main.js`.
- The Prisma CLI is a devDependency: build/release stages must install dev
  dependencies. See `README.md` -> "Production Deployment".
- The frontend requires `NEXT_PUBLIC_API_BASE_URL` at build time.

## 11. Stage B frozen contracts

Stage B must not silently change any of the following:

1. `Team.adminId` is the only source of Team administrative authority.
2. Teamless Tasks keep the creator rule and the named-reviewer rule.
3. `SUPER_ADMIN` is not widened for Team review or Team mutation beyond its
   organization-wide role.
4. The `404` (out of scope) versus `403` (readable, unauthorized) split.
5. Privacy-safe not-found responses are not replaced with disclosing errors.
6. Mutations authorize from live data inside a serializable transaction.
7. AI candidate eligibility equals manual-assignment eligibility, and the AI
   boundary stays frozen absent a new authorization.
8. Activity metadata remains allowlisted per action.

Related documents: `AGENTS.md` (agent/developer entry point), `README.md`
(setup and deployment), `resource/stage-a-risk-signoff.md` (open residual risks).

## 12. UI-FIDELITY-P2 additive contracts (2026-12-09)

These endpoints were added for the owner-approved UI batch. Both are additive;
no existing response shape, role gate or calculation was changed.

### `GET /teams/directory?page=&limit=`

- Roles: `SUPER_ADMIN`, `ADMIN` (same gate as `GET /teams`).
- Scope: `buildTeamScopeWhere(viewer)`; an Admin only ever reads their own Teams.
- Returns `{ scope, data, meta, totals }`. `data[]` adds `adminName`,
  `memberCount`, `objectiveCount`, `activeTasks`, `overdueTasks`,
  `reviewQueueTasks`, `revisionRequiredTasks` per Team; `totals` carries the same
  values summed across the **whole** scoped population plus `teamsAtRisk`.
- Every count comes from a scoped `groupBy`, never a page sample or a per-Team
  N+1. `overdueTasks` keeps the canonical derived rule (`dueAt < now` and not
  `COMPLETED`/`CANCELLED`). `teamsAtRisk` is the explicit rule "has at least one
  overdue task"; no capacity, utilisation or success score is produced.

### `GET /dashboard/kpi-comparison`

- Roles: `SUPER_ADMIN`, `ADMIN`, `MEMBER`; scope is `buildTaskScopeWhere(viewer)`.
- Returns `{ role, context, windowDays: 7, baselineAt, previous }` where
  `previous` holds `totalTasks`, `completedTasks`, `inProgressTasks`,
  `overdueTasks` **as of** `asOf - 7 days`.
- Reconstruction: population = tasks with `createdAt < baselineAt`; a task with
  `completedAt`/`cancelledAt <= baselineAt` is terminal then; otherwise the last
  `TaskStatusHistory.toStatus` at or before the baseline is used, defaulting to
  `PENDING`. `overdueTasks` applies the canonical rule at the baseline instant.
- The window is fixed server-side; the client cannot request a different one.
  The frontend derives a delta only when the matching previous value is `> 0`;
  otherwise it renders "No prior baseline" rather than `0%`.

## 13. USER-PROFILE-B1 additive contract (2026-12-11)

`GET /api/v1/profile` and `PATCH /api/v1/profile` are additive. No session,
Viewer, Admin or Member response shape, role gate or workflow changed. The full
record is `resource/user-profile-b1-handoff.md`.

- Both routes use `ViewerContextGuard`, `AccountStatusGuard` and
  `OperixRoleGuard` with an explicit `SUPER_ADMIN`/`ADMIN`/`MEMBER` requirement.
  There is no subject parameter: the service reads the live session identity, so
  a caller can only read or update their own profile. A suspended or inactive
  account is stopped by `AccountStatusGuard` before the service runs.
- Read returns the public User UUID, stored `name`, `email`, `emailVerified`,
  `image`, `employeeId`, `designation`, `role`, `status`, `passwordSetupRequired`,
  `createdAt`, `updatedAt`, the current Team summary (`id`, `name` public
  identifiers) or `null`, the administered Team summaries, and
  `editableFields: ['name', 'designation']`. Credential and session columns are
  never selected.
- Write accepts only `name` (trimmed, 1-120) and `designation` (trimmed, up to
  120, nullable). The global `ValidationPipe` (`whitelist`,
  `forbidNonWhitelisted`) rejects any other property with `400` before the
  service runs, and the service rebuilds the write payload from those two fields.
  `email`, `employeeId`, `role`, `status`, Team membership, credentials and
  account lifecycle stay owned by their existing workflows.
- A successful change writes one `PROFILE_UPDATED` Activity row (actor = self,
  field names only); a no-op request writes nothing. The Member Activity scope
  already includes `entityType: 'USER', entityId = self`, so the row is visible
  to its owner.
- No schema change and no migration. `User.image` is read-only because Operix
  has no avatar write path or file-to-user linkage yet; see the handoff.

## 14. CONNECT-B1 additive database contract (2026-12-13)

The Connect V1 database foundation is additive. No existing table column, index
or endpoint changed, and no Connect runtime code exists yet. The full record is
`resource/connect-b1-handoff.md`.

- Seven new tables (`chat_conversation`, `chat_channel`, `chat_participant`,
  `chat_message`, `chat_reaction`, `chat_read_position`, `chat_presence`) and
  four enums.
- `ChatConversation.public_id` is the single public identifier for DMs and
  channels; internal cuids are never exposed. Message sequences are `BIGINT` and
  must be serialized as JSON strings.
- Message order is allocated by atomically advancing
  `ChatConversation.sequenceCounter` under the conversation row lock inside the
  send transaction. A later-committing message cannot receive a smaller sequence
  than an already-visible message. The unique `(conversationId, sequence)`
  constraint is the backstop.
- DM pair uniqueness is database-enforced regardless of insertion order (unique
  expression index over `LEAST`/`GREATEST` of the two endpoint FKs). Channel ↔
  conversation consistency is database-enforced by a composite FK plus a CHECK.
  "Exactly two DM participants" and "exactly one channel row" remain B2
  transaction invariants.
- `TEAM` channels use `ON DELETE RESTRICT` to `Team`; the Team lifecycle is
  unchanged.
- Search uses an expression GIN index with `to_tsvector('simple', body)`; no
  external search service and no persisted AI summary.
- Presence is separate from `User.status`. `chat_presence` stores only
  `lastSeenAt` and a visibility preference; live presence and heartbeats belong
  to CONNECT-B3 and must not write to PostgreSQL per heartbeat.

## 15. CONNECT-B2 REST foundation contract (2026-12-13)

The Connect REST backend is additive. No Prisma schema or migration changed and
no existing module behaviour was altered. The full record is
`resource/connect-b2-handoff.md`.

- Routes live under `/api/v1/connect` and are available to SUPER_ADMIN, ADMIN
  and MEMBER only as the owner-approved policy allows. The caller is always the
  authenticated session; no route accepts an actor or sender id.
- `ChatAccessService.loadReadableConversation` is the single authorization gate:
  a participant row is always required, and a TEAM channel additionally requires
  live `Team.adminId`/`TeamMember` eligibility. Missing, unauthorized and
  revoked access all return `404 CONNECT_CONVERSATION_NOT_FOUND`.
- Direct conversations are create-or-find. The canonical `(LEAST, GREATEST)`
  database index decides the winner; a concurrent loser returns the committed
  conversation. The conversation, both participants and both read positions are
  written in one transaction.
- Sending requires a `clientMessageId` and allocates the sequence with the
  transactional conversation-row `UPDATE ... RETURNING`, exactly as CONNECT-B1
  specified. A retry with the same content returns the original message; the
  same key with different content is `409 CONNECT_MESSAGE_ID_REUSED`.
- Message history is cursor-based on conversation-local `sequence` strings
  (default 50, maximum 100), not timestamps or offsets. BigInt values are always
  JSON strings.
- Unread is **not** `sequenceCounter - lastReadSequence`. It counts messages
  beyond the viewer's read position whose author is someone else, in one grouped
  query per page. Read positions advance with
  `GREATEST(lastReadSequence, $3)` and never move backwards. A future or
  non-existent cursor is rejected.
- Reactions are idempotent by primary key; a repeated add or remove is safe and
  returns true aggregate counts plus the viewer's state.
- Channel creation writes the conversation, channel, owner participant and owner
  read position atomically. Visibility and Team scope are immutable in V1;
  archiving is not exposed because the schema has no archive column.
- Super Admin has no implicit access to private channels or unrelated DMs.
  Losing Team membership revokes Team-channel access immediately.
- No WebSocket gateway, live presence, search, AI summary, file upload or
  notification delivery exists in this stage. `resolvePublicReference` now
  resolves `CHAT_CONVERSATION` so CONNECT-B3 can notify without exposing a cuid.

## 16. CONNECT-B3 real-time transport contract (2026-12-14)

- The Socket.IO namespace is `/connect`. The handshake reuses the Better Auth
  session cookie, requires an `ACTIVE` account, and the HTTP adapter rejects any
  Origin outside `FRONTEND_URL` before the upgrade. No payload may assert an
  identity.
- A client subscribes with a public conversation UUID; the server runs the same
  `ChatAccessService.loadReadableConversation` gate as REST and joins
  `conversation:<publicUuid>` only on success. Clients never name rooms, and all
  denials keep the `404 CONNECT_CONVERSATION_NOT_FOUND` contract.
- Socket sends call `ChatMessageService`; reads call
  `ChatReadPositionService`; reactions remain REST-only. Every server event is
  published strictly after the database commit, so a rollback cannot emit and a
  broadcast failure cannot invalidate the stored row.
- Public event names are fixed: client `connect:subscribe`,
  `connect:unsubscribe`, `message:send`, `message:read`, `typing:start`,
  `typing:stop`, `presence:heartbeat`, `presence:activity`; server
  `connect:ready`, `message:created`, `read:updated`, `reaction:changed`,
  `typing:changed`, `presence:changed`, `conversation:updated`.
- Presence is ephemeral (ONLINE/AWAY/OFFLINE) and independent of account
  status. One active connection keeps the user ONLINE; all idle connections mean
  AWAY; OFFLINE follows a grace period after the last disconnect. `lastSeenAt` is
  written only on the OFFLINE transition and `ChatPresenceVisibility.NOBODY`
  suppresses broadcasts.
- Typing is ephemeral, per conversation and per tab, with automatic expiry;
  nothing is persisted.
- Account status changes, Team transfers and Admin reassignment evict live
  subscriptions promptly, and a periodic sweep revalidates every session. This is
  in-process only: multi-instance fan-out and cross-instance eviction require a
  shared adapter/bus that is not approved or implemented.
- Missed messages are recovered over REST with the `after` sequence cursor;
  Socket.IO connection-state recovery is intentionally not used.

See `resource/connect-b3-handoff.md` for the full design, event payloads,
verification results and deployment prerequisites.

## 17. CONNECT-B4 message search contract (2026-12-14)

- `GET /api/v1/connect/search` is the only Connect search surface. Parameters
  are `q`, `conversationId`, `senderId`, `from`, `to`, `sort`, `page` and
  `limit`; every one is optional and whitelisted. A channel is addressed by its
  conversation public UUID, because CONNECT-B2 already returns the conversation
  UUID as a channel's `id`.
- Authorization is a join predicate in the same statement as the full-text
  match: participant row, plus live Team membership or Team administration for
  TEAM channels. No message is fetched and filtered in memory, and `total` uses
  the identical predicate, so an unauthorized message or count is never
  observable. A Super Admin has no bypass.
- The `conversationId` filter reuses `ChatAccessService.loadReadableConversation`
  and therefore keeps the privacy-safe `404 CONNECT_CONVERSATION_NOT_FOUND`
  result. An unknown `senderId` returns an empty page instead of a 404 so the
  endpoint cannot confirm account existence.
- The query predicate is textually identical to the CONNECT-B1 GIN expression
  `to_tsvector('simple', "body") @@ websearch_to_tsquery('simple', $1)`.
  `simple` is whole-word only: no stemming, prefix, substring, fuzzy or
  multilingual stemming is implemented, and `pg_trgm` is not installed.
- Responses expose public UUIDs, a decimal-string sequence, a plain-text
  excerpt of at most 240 characters, and `relevance` only for text queries
  (`null` for a filter-only browse). No internal cuid and no database-authored
  HTML is returned.
- Paging is offset based (`page`/`limit`, maximum 50) with a deterministic
  `createdAt`/`id` tie-breaker. It is not a consistent snapshot across inserts.
- Reactions remain REST-only and idempotent. A mutation publishes
  `reaction:changed` only when a row actually changed, and the payload stays
  viewer-neutral (`{emoji, count}`); the actor's `reactedByViewer` exists only in
  the REST response.

See `resource/connect-b4-handoff.md` for the full design, contract, `EXPLAIN`
evidence, verification results and limitations.

## 18. CONNECT-N1 Direct Message notification contract (2026-12-14)

- A newly persisted one-to-one Direct Message creates exactly one notification
  for the receiving participant, inside the same database transaction as the
  message. A rollback leaves neither; a committed send cannot be missing its
  notification. Channel messages create no notification.
- The recipient is derived from the stored DIRECT conversation endpoints, never
  from request input. The sender is excluded by construction, an inactive
  counterpart keeps the conversation read-only (`409 CONNECT_CONVERSATION_READ_ONLY`),
  and a sender who is not an endpoint is refused with the privacy-safe
  `404 CONNECT_CONVERSATION_NOT_FOUND`.
- The notification uses the existing Notification model and response contract:
  `type = DIRECT_MESSAGE_RECEIVED`, `targetType = CHAT_CONVERSATION` and the
  conversation's **public UUID** as `targetId`. The stored internal `targetId`
  is never exposed. The message body is not copied into the notification; only
  the sender display name appears.
- `clientMessageId` idempotency protects the notification too: a same-content
  retry returns the stored message (`created: false`) without a second
  notification, and the losing side of a concurrent duplicate race rolls back
  its message and notification together.
- After commit, `notification:created` is emitted with the exact REST
  notification payload to the receiver's private user room on the existing
  `/connect` namespace. It is never broadcast to a conversation room. Delivery
  is best effort; reconciliation is `GET /api/v1/notifications`.
- Connect unread messages (`chat_read_position`) and global unread
  notifications (`notification.readAt`) remain separate counters. Reading one
  never marks the other read, and no conversation-targeted bulk read sync exists.
- No schema, migration, gateway, preference table or frontend change was added.

See `resource/connect-n1-handoff.md` for the full design, contract,
verification results and limitations.

## 19. CONNECT-AI1 conversation summary contract (2026-12-14)

- `POST /api/v1/connect/conversations/:conversationId/summary` returns an
  advisory, read-only summary. The caller must already hold the CONNECT-B2 read
  grant: a participant row plus, for a TEAM channel, live Team eligibility. The
  gate is re-run after generation, so a Team transfer or membership revocation
  during a slow model call fails closed before the summary is released. A Super
  Admin has no implicit access to an unrelated Direct Message or private channel.
- Ranges are `LAST_50` (default), `UNREAD`, `TODAY` and `CUSTOM`.
  `TODAY` uses the UTC calendar day. `CUSTOM` requires absolute ISO 8601
  instants with an explicit `Z` or offset, treats both bounds as inclusive,
  rejects reversed ranges, and caps the span at 31 days. Bounds supplied for a
  non-CUSTOM range are rejected rather than ignored.
- `UNREAD` reuses the CONNECT-B2 read position and sender-exclusion rule. A
  future or corrupt read cursor is clamped to the committed sequence counter and
  never selects messages the viewer did not receive.
- Input is bounded to 200 messages and 20,000 UTF-16 characters; `LAST_50` is
  capped at 50. Selection is deterministic: the newest messages in scope are
  kept, then restored to chronological order. `messages.truncated` and a
  server limitation disclose any count, fixed-window or character truncation.
- The shared `AiService` and Gemini provider are reused. No second provider,
  SDK or model configuration exists. Output is schema-constrained and then
  strictly validated, including that every cited source sequence belongs to the
  exact input. A fabricated reference is invalid output, retried at most once.
- Conversation content is transport-safe untrusted data: each message is JSON
  serialized inside a per-request nonce fence. The server-owned system
  instruction never interpolates conversation text, forbids instruction
  following, cross-conversation retrieval, tool use and invented owners,
  deadlines, decisions or commitments. An action item is never an Operix Task.
- Nothing is persisted: no summary table/history, Task, Notification, Activity,
  message mutation, real-time event or shared cache. A provider failure cannot
  affect messaging records. Logs contain only role, conversation type, range,
  counts, attempts, latency and outcome - never message bodies, prompts,
  generated text or conversation identifiers.
- Abuse controls are five requests per user per hour through the existing
  per-user throttler, plus a 30-second in-process per-user/per-conversation
  cooldown. The route is marked `@UserThrottled()` so the globally registered
  address-keyed guard skips it; `OperixUserThrottlerGuard` remains the
  identity-scoped control and a long per-user window cannot become a per-IP
  outage. The cooldown is single-instance and is not described as a distributed
  quota. Existing `AI_DISABLED`, timeout, provider-unavailable, rate-limit,
  invalid-output and account-status errors are reused.
- No schema, migration, gateway, Redis dependency, notification change or
  frontend change was added. Provider data-handling approval remains a
  deployment prerequisite.

See `resource/connect-ai1-handoff.md` for the full design, contract,
verification results and limitations.

## 20. CONNECT-R1 Team-channel ownership contract (2026-12-14)

- An ADMIN who administers a Team still creates a TEAM channel as its owner and
  `ADMIN` participant. A SUPER_ADMIN may still create a TEAM channel for any
  Team, but the Team's current administrator becomes the operational owner. The
  Super Admin is not added as a participant, receives no message access, and
  cannot self-join the channel.
- A Super Admin-created TEAM channel is therefore manageable even though its
  creator cannot read it. The create response reports `viewerRole: null` for that
  creator, matching the existing channel-list contract. Public UUIDs and every
  other response field are unchanged.
- Creation is refused with
  `409 CONNECT_CHANNEL_TEAM_ADMIN_UNAVAILABLE` when the Team administrator is
  not `ACTIVE`. The transaction writes the conversation, channel row, owner
  participant and owner read position atomically, so a committed creation can
  never leave an invalid owner or an unmanageable channel.
- Team transfer, Admin reassignment, channel ownership transfer, PRIVATE and
  ORGANIZATION authorization and the live Team read gate are unchanged. A member
  who loses Team eligibility still loses read and send access immediately, even
  while the stale participant row remains.
- Recovery of orphaned TEAM-channel ownership is **not implemented**. It requires
  a new permission limited to the Team's current administrator for that Team's
  TEAM channels, with no message-history access, no PRIVATE/DM scope and no
  global Super Admin recovery. The exact proposal is recorded in
  `resource/connect-r1-handoff.md` §4 and needs owner approval.
- No schema, migration, Redis dependency, frontend, notification, AI or real-time
  redesign change was added.

See `resource/connect-r1-handoff.md` for the defect reproduction, corrected
behavior, verification results and residual limitations.

## 21. AI-OPS-B1 Open Ops conversation contract (2026-12-18)

- `POST /api/v1/assistant/ask` remains unchanged and stateless. Open Ops adds
  `/api/v1/assistant/conversations` CRUD plus paginated
  `/assistant/conversations/:conversationId/messages` history and
  `POST .../messages` send on the existing `AssistantService` planner → authorized
  read → answer pipeline. No second AI architecture was introduced.
- Conversation and message storage is additive only:
  `assistant_conversation` and `assistant_message` with public UUID identifiers,
  owner-scoped reads/writes and database CHECK constraints. Delete requires
  `?confirm=true` and cascades messages.
- Ownership is always the authenticated session user; a foreign or deleted
  conversation returns privacy-safe `404 ASSISTANT_CONVERSATION_NOT_FOUND` for
  Super Admin, Admin and Member alike. Every turn re-evaluates current role/team
  authorization; role/team changes do not transfer conversation ownership or
  grant access to new data.
- User and validated assistant messages are persisted atomically only after a
  successful pipeline result; provider failure/timeout/rate limit/invalid output,
  AI-disabled state, account suspension or conversation deletion stores nothing.
  Sequence allocation is serialized on the conversation row in commit order.
- Multi-turn context is bounded to the latest 12 messages / 6,000 characters of
  the same conversation and passed as nonce-fenced untrusted data to planner and
  answer prompts. Context never crosses conversations; `/assistant/ask` passes
  no history.
- Authorized data capabilities remain Ask Operix V1: Task queries through
  `TaskService.listTasks` (narrow/role scope) for all active roles and Operations
  Snapshot through `DashboardService.getAiOperationalSnapshot` for Admin/Super
  Admin only. Open Ops is advisory and read-only; it writes no business records,
  Notifications, Activity, real-time events or emails.
- Send is limited to 10 requests/minute per authenticated user through
  `OperixUserThrottlerGuard` with `@UserThrottled()`; shared AI timeout, retries
  and error codes are unchanged. No new environment variables were added.
- Verification: full unit **139 suites / 1,330 tests**; full integration on a
  pristine disposable PostgreSQL 18.1 database **46 suites / 369 tests**; AI
  regression integration **6 suites / 39 tests**; migration deploy 26/26;
  typecheck, lint, format, Prisma validate, build and `git diff --check` pass.

See `resource/ai-ops-b1-contract.md` for the API contract and
`resource/ai-ops-b1-handoff.md` for the implementation, verification details,
frontend integration notes and residual limitations.

## 22. TASK-WORKFLOW-F1 additive contracts (2026-12-21)

- **Submission editing is author-only and revisioned.** `PATCH
/api/v1/submissions/:submissionId` accepts `submissionText` plus optional
  `expectedRevision`; stale edits return `409 CONCURRENT_MODIFICATION`. Only the
  original author who is currently responsible may edit the latest unreviewed
  Submission inside the deadline/workflow window; no Super Admin override.
  `TaskSubmission.editRevision` starts at 0, each text edit increments it and
  appends an immutable `TaskSubmissionRevision` snapshot (revision 0 is backfilled
  from currently stored text only). `GET /submissions/:submissionId/revisions`
  returns history to authorized Submission readers.
- **Safe cancellation and categories.** `POST /api/v1/tasks/:taskId/cancel`
  (`CancelTaskDto` optional `note` max 1,000) is role/Team-authorized only for
  `PENDING` or unstarted `ASSIGNED` Tasks with `_count.submissions === 0`; it
  atomically cancels pending Task reminders/distributions, writes status history
  and `TASK_CANCELLED` Activity, and notifies the responsible user when distinct.
  `GET /api/v1/tasks/categories` serves active/inactive categories to
  `SUPER_ADMIN`/`ADMIN`.
- **Flexible bulk targeting and idempotency.** `POST /api/v1/tasks/bulk` adds
  `recipientMode` (`EVERYONE` default, `TEAM_MEMBERS_ONLY`, `TEAM_ADMINS_ONLY`,
  `SELECTED_INDIVIDUALS`), `recipientUserIds` (1-200 public UUIDs for selected
  mode), and optional `idempotencyKey` (8-128 chars; unique per creator). Replays
  return the original batch response without new Tasks/notifications/mail.
  `GET /api/v1/tasks/bulk/recipient-options` provides authorized bounded search
  and `GET /api/v1/tasks/bulk/recipients` accepts `recipientMode`/`recipientIds`.
  Recurring batches persist `recipientMode` and selected recipients and revalidate
  each occurrence.
- **Review queue and storage capability.** `GET /api/v1/reviews/pending` is
  `ADMIN`/`SUPER_ADMIN` only and returns up to 100 latest unreviewed
  `SUBMITTED`/`RESUBMITTED` Submissions in live review authority.
  `GET /api/v1/files/capabilities` returns `enabled`, `maxFiles`,
  `maxFileSizeBytes`, and `allowedMimeTypes` without provider credentials.
  Storage provider errors are logged safely without credentials or URLs.
  Submission review actions remain `APPROVE` and `REQUEST_REVISION` only.
- **Recurring reminder opt-out.** `task_recurrence.reminderLeadMinutes` is now
  nullable with no DB default. Create keeps the legacy 1,440-minute default when
  omitted; explicit `null` persists disabled reminders. Series updates reschedule
  pending occurrence reminders or cancel them when disabled; sent reminders are
  untouched.
- **Member-to-Admin promotion requests.** Additive
  `AdminPromotionRequest` table/enum plus partial unique index enforcing one
  `PENDING` request per requester. Routes: `POST /api/v1/admin-promotion-requests`
  (`MEMBER`, required `reason` up to 2,000, 5/min), `GET .../me` (any active
  role), `GET ...` and `GET .../:requestId` (`SUPER_ADMIN` only), and
  `POST .../:requestId/approve|reject` (`SUPER_ADMIN` only, optional `note`/
  `reason` up to 2,000). Approval uses a serializable transaction with row locks,
  verifies active Member eligibility, and blocks with
  `409 ADMIN_PROMOTION_BLOCKED_BY_UNRESOLVED_WORK` and
  `details.blockers[]` when the requester has active Task assignments, pending
  Submissions, pending reviewer obligations, active Team recurrences, or active
  selected-individual batch recurrences. Once safe, it updates role to `ADMIN`,
  atomically removes the obsolete Member-role `TeamMember` row, preserves
  historical Task/Team attribution, never assigns Team `adminId` or expands Team
  access, resolves review notifications, emits result notification and Activity
  (metadata allowlisted). Rejection leaves role/Team unchanged and allows a
  future request subject to rate limits; no withdrawal endpoint exists. Promotion
  delivery is in-app notification only (no email template).
- **Migrations (additive, verified against disposable PostgreSQL in R1).**
  `20261221090000_submission_edit_revisions`,
  `20261221090100_task_recurrence_optional_reminder`,
  `20261221090200_task_batch_targeting_idempotency`,
  `20261221090300_admin_promotion_requests`. Review and apply with
  `pnpm prisma:deploy` only in an approved environment; legacy submission
  revision-0 rows are backfilled from current text. R1 applied all 30 migrations
  to a fresh disposable local PostgreSQL 18.1 database and verified an upgrade
  from a pre-F1 schema with representative legacy rows (revision-0 snapshots for
  text and NULL submissions, preserved recurrence lead time and new NULL
  support, `EVERYONE` batch defaults, idempotency uniqueness, partial pending
  promotion uniqueness). The shared Neon database and `.env.test.local` were
  never contacted.
- **Verification:** backend unit **144 suites / 1,356 tests**; backend isolated
  integration **53 suites / 396 tests** (including 7 new R1 F1 specs covering
  author-only edits/revisions, review queue, cancellation, bulk targeting/
  idempotency/recurrence, cron dispatch, file capabilities, and Admin promotion
  approval/blockers/concurrency/security); sibling frontend unit **230 files /
  2,268 tests**; backend Prisma validate/generate, typecheck, lint, format
  check, build, and `git diff --check` pass; frontend typecheck, lint, format
  check, test, and build pass. R1 Playwright browser verification passed 15
  flows (125 screenshots, 3 recordings) and 84 viewport/theme matrix checks
  (7 viewports, light/dark) with zero horizontal overflow violations. Live
  Cloudinary upload, real SMTP delivery, Vercel cron invocation, and production
  migration/deployment remain unverified.

## PERFORMANCE-INTELLIGENCE-F1 canonical decisions (2026-12-23)

- **KPI configuration and scope.** `GET /kpi/workspace` now returns additive
  `currentWeek`, objective `description` and scoped `linkedTasks`, and per-target
  `cadence`, `unavailableReason` and `goalAchieved`. `POST /kpi/objectives`
  accepts optional `description`; `PATCH /api/v1/kpi/objectives/:objectiveId`
  (`SUPER_ADMIN` only) updates title/description/linked Tasks atomically.
  `PUT /kpi/targets` accepts optional `cadence` (`MONTHLY` default, `WEEKLY`);
  closed weeks and closed months remain immutable. Existing validation keeps
  targets positive (zero target unsupported), actual zero measurable, and
  missing/no-deadline measurements `null` with an explicit reason.
- **Period tracking.** New `GET /api/v1/kpi/periods?cadence=WEEKLY|MONTHLY&period=...&teamId=...`
  returns selected-period targets (target, actual, variance, attainment,
  remaining, `goalAchieved`, `unavailableReason`) and six-period history in
  `Asia/Dhaka`. Weeks are Monday 00:00 to next Monday 00:00 half-open; months are
  first-day 00:00 to next month 00:00 half-open. Rollover is query-window based;
  Tasks and `completedAt` are never reset. Recurring Task occurrences count as
  their persisted Task rows. Future periods return unavailable rather than zero.
- **Management Reports breakdown.** Super Admin overview adds additive
  `managementReportBreakdown` (`period`, `start`, `endExclusive`, `timezone`,
  `total`, `counts`) scoped to current business-month `createdAt`, matching PRD
  42.1. Frontend renders total/share and an explanatory empty state for total
  zero. Open-work report counters remain live and unscoped by month.
- **Canonical Team risk.** Risk remains "at least one derived-overdue Task in the
  Team": `dueAt < now AND status NOT IN (COMPLETED, CANCELLED)`. Persisted
  `TeamRiskEpisode` uses unique `activeEpisodeKey = teamId` while active and
  clears it on resolution so re-entry is a new episode. Active Team Admin risk
  notifications use `TEAM_AT_RISK`/`TEAM_RISK`; Member overdue notifications use
  `TASK_OVERDUE`/`TASK`. Notification `dedupeKey` (unique, nullable) makes
  scheduler and concurrent reconciliation idempotent. `GET
/api/v1/dashboard/at-risk-teams` is `ADMIN`-only, computes live canonical risk,
  lazily syncs viewer Teams' episodes/notifications and returns episode ids/counts
  for the login alert. Risk changes are reconciled on Task complete/cancel/update/
  assignment/claim/release, review approval, Team admin/member/transfer changes,
  member/admin status changes, and scheduler runs.
- **Login alert.** Dashboard shell shows an authorized Admin one accessible
  dismissible modal per risk episode per browser login session using
  `sessionStorage` keyed by viewer + login session id; the id rotates on sign-in
  and clears on sign-out. Same episode does not reopen on reload/navigation; a new
  episode or later login can present again. `TEAM_RISK` notifications deep-link
  to `/tasks?overdue=1`, and the Tasks page applies the URL overdue filter.
- **Completion recognition and goals.** Direct completion and review approval
  create idempotent completion feedback/Team Admin updates and evaluate
  configured `COMPLETED_TASKS`/`ON_TIME_COMPLETION_RATE` targets for the Task's
  weekly/monthly period and scope. Review approval keeps the existing approval
  notification type with Task title/reference/completion time and `TASK` target;
  revision requests never create completion recognition. Goal achievement
  notifications (`GOAL_ACHIEVED`) are one per target/recipient/period and are
  also reconciled by the scheduler for current periods. Member direct-complete
  toast fires only after a committed `COMPLETED` transition; submission toasts
  confirm awaiting review and never claim completion.
- **Scheduler.** `TaskAutomationService.run` runs existing reminders/recurrence/
  bulk/distribution then Team risk reconciliation and current-period goal
  reconciliation. `vercel.json` cadence is unchanged (daily 00:00 UTC); timely
  deadline-crossing notifications therefore depend on scheduler cadence or an
  authorized cadence change.
- **Migration (additive).** `20261223090000_performance_intelligence_f1` adds
  `KpiObjective.description`, `KpiTarget.cadence` + widened period + compound
  unique, `Notification.dedupeKey` unique, and `TeamRiskEpisode`. Existing
  monthly targets default `MONTHLY`. Verified on fresh disposable PostgreSQL
  (all migrations applied); production migration/deployment not performed.
- **Verification:** backend unit **146 suites / 1,367 tests**; backend disposable
  PostgreSQL integration **56 suites / 415 tests**; frontend **238 files / 2,347
  tests**; backend/frontend typecheck, lint, format check, build, Prisma
  validate/generate pass. Local synthetic Playwright browser verification passed
  **38 checks / 14 screenshots** with zero unexpected console errors covering
  login risk alert/dismissal, overdue deep link, Team at-risk card, KPI objective
  create/edit/persistence, monthly/weekly previous-period goal tracking, report
  breakdown, direct-completion toast, review submission confirmation, member/admin
  notification inboxes, mobile 390px no-overflow and theme toggle. Live
  Vercel/Neon/Cloudinary/SMTP/staging HTTPS/Connect remain unverified.

## Task Management Lifecycle (F1)

- `TaskStatus.DRAFT` is an explicit, Super-Admin-managed recovery state. It is
  not active work: non-Super-Admin Task scopes, open-claim reads, overdue
  calculations and operational aggregates exclude it.
- A creator Super Admin may edit their own eligible `IN_PROGRESS` Task; existing
  Admin/Super Admin editing authority and locks remain intact. Meaningful edits
  notify the current Responsible User once.
- A creator Super Admin may move an unstarted eligible Task to Draft. Active
  assignments are closed with `unassignedAt` (never deleted), pending reminders
  cancel, and history is retained. Super Admins may edit, publish or assign a
  Draft; other roles cannot read it.
- Only the original Super Admin creator may permanently delete an eligible
  Draft. Protected dependencies return `409`; attachments must be removed
  first. Successful deletion creates an immutable `TaskDeletionAudit` snapshot,
  preserves Activity and detaches Task-targeted Notification links.
- Migration `20261228090000_task_management_lifecycle_f1` adds the enum value and
  `task_deletion_audit`. It is additive; existing Tasks are not backfilled.
  PostgreSQL enum values are forward-only. Verified locally on disposable
  PostgreSQL; production migration/deployment was not performed.
