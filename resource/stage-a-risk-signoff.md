# Stage A Residual-Risk Sign-off

Status: **OPEN — no item is accepted.** Every decision below is
`AWAITING PRODUCT OWNER`. Engineering recorded the risk, its bound and a
recommendation; engineering does not approve product risk on the owner's behalf.

How to use: the product owner sets `Decision` to one of `ACCEPT`, `FIX`, or
`DEFER` (with a target batch), fills `Owner`, `Decision date`, and confirms the
`Review trigger`. A row is closed only when those fields are complete.
`resource/stage-a-handoff.md` describes the shipped behavior these items refer to.

Classification legend:

- **SECURITY** — a weakness that could affect confidentiality, integrity or
  authorization.
- **OPERATIONAL** — a supported-workflow limitation with a process dependency.
- **PRODUCT** — a functional or UX gap, not a security boundary.

---

## 1. Bounded request-scope read race

- **Class:** SECURITY (low)
- **Evidence:** `buildTaskScopeWhere`, `buildSubmissionScopeWhere` and
  `buildMemberScopeWhere` filter reads with `teamId IN viewer.scope.teamIds`, a
  snapshot taken once per request by `ViewerContextGuard`. A Team handover that
  commits mid-request can still satisfy that snapshot for the remaining read.
- **Bound:** reads only, one in-flight request, not observable across requests.
  Writes do not rely on it: Task, Submission, attachment, recurrence, bulk,
  inventory and Member updates re-authorize from live data inside a serializable
  transaction (A2.1, A3, A3-R1, A-S1).
- **Owner:** Product owner with engineering
- **Severity:** Low — a just-demoted Admin may read one page/record that they
  administered microseconds earlier.
- **Business impact:** negligible confidentiality exposure; no privilege gain and
  no unauthorized write.
- **Recommendation:** ACCEPT. Closing it fully requires a relation-based read
  predicate, which changes the accepted A3 `403` case to `404` and is a contract
  change, so it should be its own authorized batch if it is ever done.
- **Decision date:** —
- **Review trigger:** any change to Task/Submission/Member read scope policies, or
  any report of post-demotion data exposure.
- **Decision:** AWAITING PRODUCT OWNER

## 2. Historical Import requires a trained operator

- **Class:** OPERATIONAL
- **Evidence:** all import routes are `SUPER_ADMIN`-only and there is no frontend
  import surface (`POST /api/v1/imports/members*`, `.../historical-tasks*`).
- **Owner:** Product owner with operations
- **Severity:** Medium (operational, not security)
- **Business impact:** migration cannot be performed from the UI; it depends on a
  trained operator with a privileged session and a prepared workbook. Errors abort
  the transaction with `IMPORT_VERIFICATION_FAILED` rather than leaving partial data.
- **Recommendation:** ACCEPT with a named operator and a written runbook before the
  migration window.
- **Decision date:** —
- **Review trigger:** before any production data migration, or if an import UI is
  scheduled.
- **Decision:** AWAITING PRODUCT OWNER

## 3. Team self-claim has no UI control

- **Class:** PRODUCT
- **Evidence:** `canToggleSelfClaim` is implemented and unit-tested on the frontend
  but has no UI consumer; `TaskDetails` exposes only the legacy GLOBAL enable
  button for `SUPER_ADMIN`. The API supports `allowSelfClaim` on Team Tasks.
- **Owner:** Product owner
- **Severity:** Low
- **Business impact:** an Admin cannot enable self-claim on a Team Task from the UI,
  and Members therefore never see a Claim action for those Tasks. No security effect.
- **Recommendation:** DEFER to a product batch (either expose the toggle under the
  tested predicate or remove the dormant capability).
- **Decision date:** —
- **Review trigger:** next Task workflow UX iteration.
- **Decision:** AWAITING PRODUCT OWNER

## 4. Historical reviewer attribution

- **Class:** PRODUCT
- **Evidence:** `Task.reviewer` keeps the reviewer chosen at creation and is not
  rewritten by a Team handover; authority is resolved separately from
  `Team.adminId` (A3-R1). No Reviewer field exists in any form.
- **Owner:** Product owner
- **Severity:** Informational
- **Business impact:** after a handover the Task shows the original reviewer while
  the current Team Admin acts. Could confuse an operator; cannot grant access.
- **Recommendation:** ACCEPT; optionally relabel the field as "Originally assigned
  reviewer" in a future UI batch.
- **Decision date:** —
- **Review trigger:** any Task detail redesign.
- **Decision:** AWAITING PRODUCT OWNER

## 5. Review notifications never resolve

- **Class:** PRODUCT (low)
- **Evidence:** submitting or resubmitting creates `TASK_SUBMITTED` /
  `TASK_RESUBMITTED` notifications with `targetType: SUBMISSION` and never sets
  `resolvedAt`. `resolveNotifications` is currently wired only for registration.
  Unread counts use `readAt`, so badges are unaffected.
- **Owner:** Product owner
- **Severity:** Low
- **Business impact:** a reviewer keeps a notification that still renders as
  actionable after a decision; no count corruption and no authorization effect.
- **Recommendation:** ACCEPT for V1; schedule resolution inside the review
  transaction in a later batch.
- **Decision date:** —
- **Review trigger:** notification center redesign or a reviewer complaint.
- **Decision:** AWAITING PRODUCT OWNER

## 6. Activity metadata sanitation hygiene

- **Class:** SECURITY (hygiene, latent)
- **Evidence:** Activity metadata is filtered by a per-action allowlist
  (`activity-metadata.helper.ts`). Member import writes `MEMBERS_IMPORTED`
  directly, which bypasses the helper; the allowlist instead contains an unused
  `MEMBER_IMPORT_EXECUTED` entry. The stored payload is an import profile id and
  three row counts — no personal data.
- **Owner:** Engineering owner
- **Severity:** Low today; latent for future edits to that payload
- **Business impact:** no current disclosure. The risk is that a future field added
  to that payload would not pass through any allowlist.
- **Recommendation:** FIX in a small test-only-impact batch (route the write through
  `writeActivity` and align the action name); safe to DEFER past release.
- **Decision date:** —
- **Review trigger:** any change to import Activity metadata.
- **Decision:** AWAITING PRODUCT OWNER

## 7. Stale frontend permissions after a Team transfer

- **Class:** PRODUCT (UX)
- **Evidence:** `hasTaskManagementAuthority`, `hasReviewAuthority`,
  `canAssignTask` and the attachment gates read `viewer.scope.teamIds` from the
  session payload; the backend re-resolves authority on every request.
- **Owner:** Product owner
- **Severity:** Low
- **Business impact:** until the viewer payload refreshes, a former Team Admin may
  see controls that fail with `404`/`403`, and a new Team Admin may miss controls.
  The error direction is always fail-closed at the API.
- **Recommendation:** ACCEPT; optional polish is to refetch the viewer after a Team
  mutation.
- **Decision date:** —
- **Review trigger:** any Team management UI change.
- **Decision:** AWAITING PRODUCT OWNER

---

## Not risk-acceptance items

Two release-mechanics gaps are **not** on this list because they must be fixed, not
accepted:

1. Untracked source modules that tracked code imports (the release commit must
   include them; see the release manifest in the Stage A handoff process).
2. A clean checkout must generate the Prisma Client before building; `pnpm build`
   now does this, and the deployment sequence is documented in `README.md`.

## Sign-off summary

| #   | Item                                   | Class       | Decision               |
| --- | -------------------------------------- | ----------- | ---------------------- |
| 1   | Bounded request-scope read race        | SECURITY    | AWAITING PRODUCT OWNER |
| 2   | Historical Import operator requirement | OPERATIONAL | AWAITING PRODUCT OWNER |
| 3   | Team self-claim UI limitation          | PRODUCT     | AWAITING PRODUCT OWNER |
| 4   | Historical reviewer attribution        | PRODUCT     | AWAITING PRODUCT OWNER |
| 5   | Unresolved review notifications        | PRODUCT     | AWAITING PRODUCT OWNER |
| 6   | Activity metadata sanitation hygiene   | SECURITY    | AWAITING PRODUCT OWNER |
| 7   | Stale frontend permissions             | PRODUCT     | AWAITING PRODUCT OWNER |

Product owner approval: ____________________ Date: ____________

## UI-FIDELITY-P2 residual notes (2026-12-09)

1. **Comparison reconstruction depends on status history and current scope.** `GET /dashboard/kpi-comparison`
   anchors terminal states on `completedAt`/`cancelledAt` and non-terminal states
   on the latest `TaskStatusHistory` row before the baseline. A legacy task that
   predates status-history writes and never had a terminal timestamp is reported
   as its creation state (`PENDING`) at the baseline. The population is the
   viewer's **current** authorised scope evaluated at the baseline instant: for a
   MEMBER that is the set of tasks currently assigned to them, not their historic
   assignment set, because assignment history is not reconstructed. This is a
   documented reconstruction limit, not a fabricated value; the UI shows "No prior
   baseline" when the previous denominator is zero.
2. **Teams capacity/workload is undefined.** The approved card's bar shows the
   measured overdue share of active tasks, and the state chip is the overdue rule.
   No capacity, utilisation or multi-level health score is produced because Operix
   has no such business definition.
3. **No isolated integration database was used for this batch.** The new Team
   directory aggregate is covered by unit tests (scoping, complete-population
   aggregation, empty scope) and the route returns `401` unauthenticated; a
   destructive integration run was intentionally not performed against the shared
   Neon branch.

## USER-PROFILE-B1 residual notes (2026-12-11)

1. **No avatar write path.** `User.image` is stored and returned read-only.
   Operix has no file-to-user linkage or avatar lifecycle (replace/delete/storage
   cleanup), and `/auth/update-user` is disabled by the documented route
   inventory. Avatar upload needs its own schema and lifecycle decision.
2. **The reference's Phone and Time Zone are not stored.** They are omitted
   rather than fabricated; adding them is a product/schema change, not a UI fix.
3. **Profile metric cards and Recent Activity are not part of the profile
   contract.** Workload, completion and on-time values belong to Dashboard/KPI/
   Performance; Activity already has `GET /activity`.
4. **No isolated integration database was used for this batch.** `TEST_DATABASE_URL`
   and `OPERIX_DISPOSABLE_DATABASE_ACK` are unset and both env files resolve to
   the owner's shared Neon database. The profile routes are covered by unit tests
   plus an in-memory HTTP application (authentication, account status, role,
   restricted-field rejection and subject-free isolation); no destructive
   integration run was performed against shared Neon.

## CONNECT-B1 residual notes (2026-12-13)

1. **Verification used a disposable local cluster.** All migration and
   constraint checks ran against a throwaway PostgreSQL 18 cluster at
   `localhost:55432` (`operix_connect_b1`); test runs pointed `DATABASE_URL` at a
   separate empty local database so the disposable preflight passed. The shared
   Neon database and `.env.test.local` were never contacted or modified. The
   workspace still has no persistent `TEST_DATABASE_URL` for CI.
2. **Message ordering is a transaction contract, not a database trigger.** The
   unique `(conversationId, sequence)` index blocks duplicate allocation, but the
   database cannot prove that a writer advanced `sequenceCounter` before
   inserting. CONNECT-B2 must keep a single send path and test concurrent sends
   and rollback.
3. **Participant exactness is not database-enforced.** A foreign key or CHECK
   cannot prove that a `DIRECT` conversation has exactly two matching
   participants or that a `CHANNEL` conversation has exactly one channel row.
   These are B2 transaction invariants and require integration tests.
4. **Team channel membership must be synchronized.** Participant rows are
   materialized for Team channels. A Team transfer that only deletes
   `TeamMember` rows leaves stale participants unless B2 re-checks live Team
   membership on read and hooks membership mutations.
5. **User and Team deletes now meet `RESTRICT`.** The new foreign keys register
   referential triggers on `user` and `team`. No delete endpoint exists today,
   but a future account or Team deletion workflow must delete or reassign
   Connect rows first.
6. **Prisma does not model the DM-pair index, the FTS index or the CHECK
   constraints.** They are authoritative and verified with `pg_indexes` and
   `pg_constraint`. `prisma migrate dev`/`db push` must not be used to
   regenerate this area; add an append-only migration instead.
7. **Full-text configuration `simple` is a product choice.** It favors
   mixed-language recall over stemming. Changing it requires a new migration
   that rebuilds the GIN index.
8. **One pre-existing integration failure was reproduced on the baseline.**
   `tests/integration/modules/tasks/team-responsibility.spec.ts:498` expects two
   tasks but receives three when the reconciliation test runs with the real
   current date (2026-12-13) against its October 2026 fixture. The same failure
   occurs on a database with only the 23 pre-Connect migrations, so it is not
   caused by CONNECT-B1 and was left unchanged.
9. **Deployment and policy decisions remain open:** real-time host (long-lived
   Node versus Vercel Functions), final DM eligibility, channel creation
   authority, notification scope, retention, AI-summary quota and presence
   visibility options. None blocks the B1 schema.

## CONNECT-B2 residual notes (2026-12-13)

1. **Verification used a disposable local cluster again.** The Connect REST
   suite and the full integration suite ran against a throwaway PostgreSQL 18
   cluster; the shared Neon database and `.env.test.local` were never contacted
   or modified. A reused database produced unrelated count-based failures from
   leftover rows, so the recorded full-suite result is from a freshly recreated
   disposable database. The workspace still has no persistent
   `TEST_DATABASE_URL` for CI.
2. **Participant and channel exactness remain transaction invariants.** The
   creation services always write two DM participants and one channel row, but
   the database cannot prove "parent has a required child". Future writers must
   reuse these services.
3. **Team revocation is read-time, not row-time.** Losing Team membership
   revokes access immediately because every read and write re-checks live
   membership, but stale `chat_participant` and `chat_read_position` rows remain
   until CONNECT-B3 synchronizes them.
4. **A Team channel owner who loses Team membership is locked out.** They cannot
   read the channel and therefore cannot transfer ownership. Recovery needs a
   Team-admin action that V1 does not provide.
5. **No retention or deletion exists.** Messages, reactions and read positions
   are immutable; there is no delete endpoint and no retention job.
6. **No notification delivery.** Only `CHAT_CONVERSATION` public-reference
   resolution is prepared. Notification policy is a mandatory CONNECT-B3/B4
   follow-up.
7. **Rate limiting relies on the global throttler.** A per-Connect distributed
   scope needs a new `ApiRateLimitScope` value and a migration, which is outside
   the approved B2 scope.
8. **Unread excludes only the viewer's own messages.** If soft deletion is
   introduced, `chat-unread.helper.ts` must also exclude deleted rows.
9. **The pre-existing task integration failure is unchanged.**
   `tests/integration/modules/tasks/team-responsibility.spec.ts:498` still
   expects 2 and receives 3 on the current date; it is unrelated to Connect and
   was not weakened. Several pre-existing bulk-task tests count global users and
   become order-dependent when every suite shares one database; the task module
   passes except for that single date-sensitive test when run on its own freshly
   migrated database. This isolation defect is unrelated to Connect.
10. **Open product decisions:** notification scope, retention, AI-summary quota,
    presence visibility beyond `EVERYONE`/`NOBODY`, and a persistent CI test
    database.

## CONNECT-B3 residual notes (2026-12-14)

1. **The real-time transport is single-instance only.** Presence, typing, room
   membership and socket rate limits live in process memory. Two Node instances
   would not share them, and the account/Team revocation hooks would not reach
   sockets held by another instance. Distributed readiness is blocked until a
   long-lived host and a shared adapter/bus are approved; no Redis code or
   production infrastructure change is included.
2. **The production host is unresolved.** `vercel.json` contains cron entries,
   and the deployment documentation does not guarantee a persistent Node
   process. A serverless target cannot hold the WebSocket upgrade, so the
   transport is validated for local and single-instance use only.
3. **Cross-instance revocation is not guaranteed.** Account suspension and Team
   transfer evict sockets synchronously on the handling instance, and every event
   re-resolves the viewer, but another instance would only converge after its own
   revalidation interval. This is a limitation, not an accepted security claim
   for multi-instance deployment.
4. **Stale Connect membership rows are preserved.** Losing Team membership stops
   delivery and denies every action through live eligibility checks, but
   `chat_participant` and `chat_read_position` rows are not deleted. Retention or
   cleanup needs its own product decision and audit trail.
5. **Team-channel ownership recovery is still unimplemented.** An owner who loses
   Team eligibility cannot transfer the channel. A narrowly scoped recovery
   permission for the Team Admin is proposed in the B3 handoff and requires a
   product decision.
6. **Real-time rate limits are not persistent.** They are fixed-window,
   per-process counters. A database-backed per-user budget would need a new table
   or enum value that was not authorized.
7. **No notification delivery exists.** The post-commit publisher and the
   `CHAT_CONVERSATION` public reference are ready, but annotation of notification
   types and DM/mention policy remains a separate stage.
8. **Socket delivery is best effort.** PostgreSQL is authoritative; a client that
   misses a packet or disconnects must recover with the REST `after` cursor and
   deduplicate by public message id. Socket.IO connection-state recovery is not
   enabled.
9. **Verification used disposable local clusters.** The real-time suite and the
   non-task integration suites ran against throwaway PostgreSQL 18 clusters; the
   shared Neon database and `.env.test.local` were never contacted or modified.
10. **The pre-existing task integration failure is unchanged.**
    `tests/integration/modules/tasks/team-responsibility.spec.ts:498` still
    expects 2 and receives 3 on the current date. The task module was verified on
    its own freshly migrated database (168/169) and was not weakened.

## CONNECT-B4 residual notes (2026-12-14)

1. **Connect search has no stemming, prefix, substring or fuzzy matching.**
   `simple` is whole-word only, which is honest for mixed English/Bengali
   content but means `invoice` does not match `invoices`. Adding `pg_trgm` or a
   different configuration requires an approved migration and an index rebuild;
   neither is included.
2. **Search pagination is not a consistent snapshot.** It is offset based with a
   `createdAt`/`id` tie-breaker. Messages inserted between page requests can
   shift the window; clients should page newest-first and deduplicate by
   `messageId`.
3. **Every page runs an exact `COUNT(*)` with the same authorization
   predicate.** That is what prevents a hidden count from leaking, but a very
   broad term in a large workspace costs two scans per request. No cached or
   approximate count was introduced.
4. **`relevance` is raw `ts_rank`.** It is not normalized to `[0,1]` and is
   comparable only within a single response. It is `null` for filter-only
   browsing.
5. **Reaction counts include users who have since lost conversation access.**
   Reaction rows are historical conversation data and no cleanup policy has
   been approved; this is the same stale-row decision recorded for CONNECT-B3.
6. **A pre-existing cross-suite isolation defect was exposed by suite ordering.**
   `kpi-workspace.spec.ts` leaves a `kpi-*` MEMBER behind, and
   `dashboard-top-contributors.spec.ts` fails closed when any MEMBER already
   exists. Adding the B4 suite changed Jest's size-based order so the KPI suite
   now runs first. Reproduced deterministically; not caused by CONNECT-B4 and
   not "fixed" by weakening the guard. The two suites are run in separate groups
   until the KPI cleanup is corrected.
7. **A Super Admin can create a TEAM channel they cannot read.** TEAM read
   access requires live Team membership or Team administration, so the creating
   Super Admin immediately fails the read gate. This is the orphaned-owner class
   already recorded for CONNECT-B3 and still needs a product decision.
8. **Search covers message bodies only.** Conversation titles, people and
   attachments are not searched, and no saved search or search analytics exists.
9. **Verification used disposable local clusters.** CONNECT-B4 unit and
   integration suites, plus the non-task and task groups, ran against throwaway
   PostgreSQL 18.1 clusters; the shared Neon database and `.env.test.local` were
   never contacted or modified.

## CONNECT-N1 residual notes (2026-12-14)

1. **One notification per Direct Message.** A burst of messages produces a
   burst of bell entries. There is no aggregation, throttling or digest, because
   that needs a product decision and (for digests) new schema.
2. **No notification preferences.** Per-user mute/opt-out for DM notifications
   is not implemented; no preference table is approved.
3. **Notification read state is not synchronized with conversation reads.** The
   bell count can remain above zero after the conversation is read. This is
   deliberate: silently marking notifications read would violate the separate
   read/resolved contract, and no target-scoped bulk read API exists.
4. **Real-time delivery is at-most-once and best effort.** Persistence is
   transactional and durable with the message; the socket packet is not.
   Recovery is the receiver-scoped notification API.
5. **Single-instance fan-out.** `notification:created` uses the CONNECT-B3
   in-process user-room registry; a second Node instance needs a shared
   adapter/bus that is still unapproved.
6. **The notification target is a creation-time snapshot.** The conversation
   public UUID is stored, not re-resolved. If a conversation were deleted, the
   notification would survive with a dangling public target; no conversation
   deletion flow exists today.
7. **No membership-based notification cleanup.** The receiver is fixed at
   creation and the User cascade removes their rows; no cleanup policy for
   former participants is approved.
8. **A Super Admin can still create a TEAM channel they cannot read**
   (carried from CONNECT-B3/B4) and the pre-existing KPI/dashboard cross-suite
   isolation defect remains. Neither was touched by N1.
9. **The pre-existing task integration failure is unchanged.**
   `tests/integration/modules/tasks/team-responsibility.spec.ts:498` still
   expects 2 and receives 3 on the current date; the task module was verified on
   its own freshly migrated database (168/169).
10. **Verification used disposable local clusters.** CONNECT-N1 unit and
    integration suites, the non-task group and the task module ran against
    throwaway PostgreSQL 18.1 databases; the shared Neon database and
    `.env.test.local` were never contacted or modified.

## CONNECT-AI1 residual notes (2026-12-14)

1. **Summaries are stateless.** No summary, history or cache is persisted, so a
   user cannot reopen a previous summary and identical requests call the provider
   again. Saved summaries would need an explicit schema and retention decision.
2. **Provider data handling is a deployment prerequisite.** Authorized message
   text is sent to the configured Gemini service. Enabling the feature in a real
   deployment requires confirming that the provider's data-handling terms meet
   the organization's requirements; the repository cannot prove that approval.
3. **The cooldown is single-instance.** The 30-second per-user/per-conversation
   cooldown is in-process, like the CONNECT-B3 rate limits. A multi-instance
   deployment shares no cooldown state; the per-user hourly throttler remains the
   cross-request budget. A distributed quota needs shared infrastructure that is
   not approved. A failed provider call still consumes the cooldown. The route is
   marked `@UserThrottled()` so the address-keyed global guard is skipped; the
   five-per-hour budget is per authenticated user only and cannot become a
   per-IP outage behind a NAT.
4. **Summaries are bounded samples.** Very long ranges keep only the newest 200
   messages or 20,000 characters and disclose the truncation. `LAST_50`
   intentionally covers only the latest 50 messages. The summary is therefore
   never a complete-history guarantee.
5. **Selection is sequence-based.** `TODAY` and `CUSTOM` filter on stored
   `createdAt` while ordering by the conversation sequence. Clock skew between
   app instances could in principle place a message near a boundary differently
   from a pure timestamp sort; the sequence still defines a stable input order.
6. **No deletion workflow exists.** Hard-deleted rows are naturally absent, but
   there is no soft-delete column, so no explicit deletion filter is applied.
   Introducing soft deletion would require updating both this selection and the
   shared unread helper.
7. **Language handling is model-driven.** The instruction prefers the dominant
   conversation language, but there is no explicit output-language option, no
   translation feature and no deterministic language assertion.
8. **Quality is bounded by the model and the input.** Output validation enforces
   shape, lengths, array bounds and source-reference membership, not factual
   truth. Users must verify important details against the original messages.
9. **The pre-existing task integration failure is unchanged.**
   `tests/integration/modules/tasks/team-responsibility.spec.ts:498` still
   expects 2 and receives 3 on the current date. CONNECT-AI1 did not touch the
   task module or weaken the test.
10. **Verification used a disposable local cluster.** CONNECT-AI1 unit and
    integration suites ran against a throwaway PostgreSQL 18.1 database; the
    shared Neon database and `.env.test.local` were never contacted or modified.

## CONNECT-R1 residual notes (2026-12-14)

1. **Orphaned TEAM-channel ownership remains unrecoverable.** A Super Admin no
   longer becomes an invalid owner at creation, but an owner who later loses
   Team eligibility still cannot transfer the channel. The exact recovery
   permission (current Team administrator, that Team's TEAM channels only, no
   message access) is proposed in `connect-r1-handoff.md` §4 and is deliberately
   not implemented pending owner approval.
2. **Team Admin reassignment does not move channel ownership.** The new Team
   Admin inherits Team tasks and Team management, not channel administration.
   Granting automatic channel ownership would be a new privilege over channel
   membership, so nothing was changed.
3. **Stale membership rows are retained.** After a Team transfer the
   `chat_participant` and `chat_read_position` rows survive, as recorded for
   CONNECT-B3/B4. They grant nothing because every read and write re-checks live
   Team eligibility, but a retention policy is still an open product decision.
4. **A Super Admin cannot reopen a Team channel they created.** This is the
   intended consequence of "no implicit message access". They receive the create
   response and nothing else; only the Team administrator owns and reads it.
5. **`viewerRole` is nullable in the channel detail response.** It is `null` only
   for a non-participant creator of a TEAM channel. The channel-list contract
   already allowed `null`; consumers must not assume a string there.
6. **Creation is not idempotent.** The post-commit 404 defect is removed, but a
   retried create after a lost response still creates a second channel. No
   idempotency key exists in the schema and no migration was allowed.
7. **Revocation remains single-instance.** CONNECT-R1 did not add Redis or a
   shared bus; cross-instance eviction is still not guaranteed.
8. **The pre-existing task integration failure is unchanged.**
   `tests/integration/modules/tasks/team-responsibility.spec.ts:498` still expects
   2 and receives 3. CONNECT-R1 did not touch the task module or weaken the test.
9. **Verification used a disposable local cluster.** CONNECT-R1 unit and
   integration suites ran against throwaway PostgreSQL 18.1 databases; the shared
   Neon database and `.env.test.local` were never contacted or modified.

## AI-OPS-B1 residual notes (2026-12-18)

1. **No streaming or real-time AI chat.** Open Ops is request/response only;
   each send waits for the shared planner/answer deadline. Streaming and
   WebSockets are not implemented.
2. **Context is a bounded recent window.** Only the latest 12 messages or 6,000
   characters of the same owner conversation are sent as context; older turns
   remain retrievable in paginated history but are not replayed to the model.
3. **Concurrent sends share a context snapshot.** Two concurrent messages can
   both read the same prior history before either commits; commit order defines
   deterministic sequence order (atomic consecutive pairs) and a failed request
   stores nothing, but no distributed lock is held across provider calls.
4. **Historical answers are stored snapshots.** A message persists the answer
   authorized at generation time. Only its owner can read it, and later turns
   re-evaluate current role/team permissions, but stored text is not
   retroactively redacted when scope changes.
5. **Per-user throttling is single-instance.** The existing Nest throttler
   storage enforces 10 message requests/minute per user in process; a
   multi-instance deployment would need shared throttle storage for a truly
   distributed quota.
6. **No retention policy beyond explicit delete.** Users can hard-delete their
   own conversation with explicit confirmation; there is no automatic expiry,
   bulk purge, soft delete, audit trail or admin retention control.
7. **No new entity categories.** Only the existing Ask Operix V1 read
   capabilities (Task queries and Admin/Super Admin Operations Snapshot) are
   supported; Teams/Members directory, Submissions, Reports, KPI, Inventory,
   Documents, Activity and named lookup remain unsupported pending product
   design and authorized read contracts.
8. **Provider data handling is a deployment prerequisite.** Authorized
   questions, bounded recent history and retrieved facts are sent to the
   configured Gemini service. Live provider connectivity and provider
   data-handling approval were not verified by the mocked test suites.
9. **Verification used disposable local databases.** All migration and
   integration runs used throwaway PostgreSQL 18.1 databases on an isolated
   local cluster; the shared Neon database and `.env.test.local` were never
   contacted or modified.

## TASK-WORKFLOW-F1 residual notes (2026-12-21)

1. **Production migration execution remains an approved-deployment step.** R1
   verified all four additive migrations on a fresh disposable local PostgreSQL
   18.1 database (30/30 applied) and on a pre-F1 upgrade fixture; the shared
   Neon database and `.env.test.local` were never touched. Production still
   requires backup, review, and `pnpm prisma:deploy` in an approved environment;
   rollback is forward-only by default (restore from backup or add a reviewed
   compensating migration).
2. **Live storage and live email are unverified.** Attachment upload requires a
   deployment with `FILE_STORAGE_ENABLED=true` and valid Cloudinary credentials;
   R1 verified the capability endpoint, disabled-state UI, disabled upload
   HTTP 503 response, safe logging, and unit/mocked paths only. In-app
   notifications are the reliable promotion/reminder contract; real SMTP
   delivery, reminder email timing, and promotion emails (not implemented) were
   not verified.
3. **Reminder precision is bounded by scheduler cadence.** `vercel.json` still
   schedules `/internal/cron/task-automation` daily at `0 0 * * *`; R1 verified
   the authenticated endpoint dispatches due reminders and recurring bulk
   occurrences on demand, but production cron invocation and timing were not
   observed. Lead-time precision depends on that cadence unless an external
   scheduler invokes the endpoint more frequently.
4. **Cancellation, targeting, and promotion DB behavior is integration-verified
   on disposable PostgreSQL only.** R1 integration tests passed (53 suites / 396
   tests) for HTTP authorization, cancellation, bulk targeting/idempotency,
   recurrence revalidation, promotion blockers, and concurrent decisions; no
   production/shared database was exercised.
5. **Viewer-role freshness is client-triggered.** The frontend revalidates
   `/viewer/me` on focus/visibility and never mutates roles locally; a long-idle
   tab can display stale permission affordances until refresh, while backend
   enforcement remains authoritative.
6. **No promotion withdrawal and no promotion email.** The schema contains a
   `CANCELLED` status value, but product policy excludes a withdrawal endpoint;
   rejected Members may request again under existing rate limits. Promotion
   notifications are in-app only.
7. **Production provider/email/cron configuration remains unverified.** R1
   browser verification used isolated fixture services on localhost and covered
   15 flows (125 screenshots, 3 recordings) plus 84 responsive/theme checks with
   zero overflow violations; real Cloudinary uploads, real SMTP transport, and
   Vercel cron delivery remain external blockers.

## PERFORMANCE-INTELLIGENCE-F1 residual notes (2026-12-23)

1. **Production migration is not applied.** The additive migration
   `20261223090000_performance_intelligence_f1` was verified against fresh
   disposable PostgreSQL only; production still requires backup, review and an
   authorized `pnpm prisma:deploy`. Rollback is forward-only by default (restore
   backup or add a reviewed compensating migration); no destructive production
   database operation was performed.
2. **Deadline-crossing alert precision depends on scheduler cadence.** The
   existing Vercel cron remains daily `0 0 * * *` (00:00 UTC); `TaskAutomationService.run`
   now reconciles Team risk and current-period goals, and key mutations trigger
   event-driven reconciliation, but a deadline crossing with no Task/Team/user
   mutation waits for the scheduler (or a future authorized cadence/external
   trigger). Login hydration also lazily syncs the viewing Admin's Teams' risk
   episodes/alerts.
3. **In-app notifications only.** Team at-risk, overdue Task, completion
   recognition and goal achievement notifications use the existing in-app
   Notification model. No new SMTP/email, Connect DM or push delivery was added
   or verified.
4. **Risk episode/login dismissal is session-scoped.** The login alert's
   one-presentation-per-session behavior is client `sessionStorage` keyed by
   viewer + rotated login session id; dismissing does not persist server-side.
   Clearing storage or a new login can present an unchanged unresolved episode.
5. **Goal achievement history is derived, not a separate ledger.** Weekly/monthly
   achievement state is computed from persisted Task completions, `completedAt`
   and current target definitions; there is no separate achievements table.
   Editing a target changes the current definition, while Activity and sent
   notifications preserve what was previously recorded. No `Consistent
Contributor` category was added because no approved threshold exists; the
   existing Top Contributors leaderboard remains the contribution-volume view.
6. **On-time rate truthfully stays unavailable without deadlines.** A configured
   `ON_TIME_COMPLETION_RATE` target returns `actual: null` with
   `NO_COMPLETED_WITH_DEADLINE` when completed Tasks in the period lack recorded
   deadlines, and future periods return `FUTURE_PERIOD`; it is never rendered as
   0%. Zero configured targets remain rejected by existing validation.
7. **Browser and provider verification are local/synthetic.** Playwright passed
   38 checks / 14 screenshots against isolated local backend/frontend and
   disposable PostgreSQL with synthetic data; live Vercel/Neon, Cloudinary,
   SMTP, staging HTTPS/cookies, cross-browser matrix and Connect acceptance were
   not performed or verified.
8. **Insights are rule-based.** KPI insights/recommendations are deterministic
   comparisons of visible measurements and do not call Gemini/AI providers.
9. **Draft lifecycle migration is forward-only in PostgreSQL.** Adding
   `TaskStatus.DRAFT` cannot be safely reversed by dropping the enum value.
   Application rollback after Drafts exist must retain Draft-aware reads or
   publish eligible Drafts first. Permanent deletion retains an immutable
   `TaskDeletionAudit` snapshot and Activity; original cascading status-history
   rows are not separately retained after hard deletion. Production migration,
   deployment and live provider verification were not performed.
