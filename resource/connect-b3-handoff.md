# CONNECT-B3 — Authenticated Real-Time Messaging & Presence

Status: implemented locally, uncommitted, awaiting owner review.
Repository: `D:\Project\Operix-Backend`
Baseline: `1c4639c feat(connect): implement secure Direct Messages and channel REST APIs`
Branch: `Global-Task-Creation-Issue`

## 1. Scope

CONNECT-B3 adds the backend real-time transport on top of the CONNECT-B2 REST
foundation:

- authenticated Socket.IO namespace `/connect`,
- authorized conversation subscriptions,
- live message, read-position and reaction events,
- ephemeral ONLINE/AWAY/OFFLINE presence with multi-tab tracking,
- typing indicators,
- account and Team revocation,
- reconnect guidance backed by the REST sequence cursor,
- per-process connection, subscription and event limits.

Out of scope and not implemented: the Connect frontend, notifications, AI
summaries/search, file/voice/video, Redis, distributed fan-out, retention, and
any schema change.

## 2. Dependencies

Added with `pnpm add` / `pnpm add -D` against the committed lockfile:

| Package                      | Version       | Why                           |
| ---------------------------- | ------------- | ----------------------------- |
| `@nestjs/websockets`         | `11.2.12`     | Nest 11 gateway primitives    |
| `@nestjs/platform-socket.io` | `11.2.12`     | Nest Socket.IO adapter        |
| `socket.io`                  | `4.8.4`       | WebSocket server              |
| `socket.io-client`           | `4.8.4` (dev) | real-socket integration tests |

Compatibility evidence: `@nestjs/core` and `@nestjs/common` are `11.2.11`;
`@nestjs/websockets@11.2.12` and `@nestjs/platform-socket.io@11.2.12` declare
peer ranges `^11.0.0` for core/common/websockets. The current `12.x` line of the
Nest WebSocket packages requires Nest 12 and was rejected. Nest documentation
(via Context7, `/nestjs/docs.nestjs.com`) confirms `@nestjs/websockets` +
`@nestjs/platform-socket.io` are the supported gateway packages and that Nest
runs no guards in `handleConnection`, so the handshake authenticates explicitly.

`pnpm install` reported only the pre-existing ignored build-script warning for
Prisma/Parcel; no dependency conflict was reported.

## 3. Gateway architecture

```
src/modules/connect/realtime/
  connect-realtime.constant.ts     namespace, event names, room names, limits
  connect-realtime.interface.ts    public event/ack contracts
  connect-realtime.options.ts      typed tunables + Nest provider token
  connect-ws-payload.ts            strict per-event payload whitelists
  connect-ws-ack.ts                policy error -> ack envelope
  connect-ws-auth.service.ts       handshake + per-event viewer revalidation
  connect-socket.registry.ts       live sockets, rooms, identity cache, emits
  connect-presence.service.ts      ONLINE/AWAY/OFFLINE state machine
  connect-typing.service.ts        ephemeral per-tab typing state
  connect-rate-limiter.service.ts  fixed-window per-user budgets
  connect-event.publisher.ts       post-commit publisher (REST + socket reuse)
  connect-subscription.service.ts  subscribe/unsubscribe/evict/revoke
  connect-maintenance.service.ts   sweeps, expiry, session revalidation
  connect.gateway.ts               the namespace handlers
src/shared/realtime/connect-io.adapter.ts  Origin allowlist + engine.io limits
```

`ConnectModule` owns every service and exports `ConnectSubscriptionService` so
the Team and account-management hooks share the same room bookkeeping. Nest
registers the gateway on the existing HTTP server; `configureApplication` installs
`ConnectIoAdapter` so `pnpm start` and the test bootstrap behave identically.

The gateway handlers are thin: payload parsing, rate limiting, viewer refresh,
then an existing B2 service. No message-insertion, read-position or reaction
logic is duplicated.

## 4. Authentication and Origin validation

Handshake (`handleConnection`):

1. `ConnectIoAdapter.allowRequest` validates the `Origin` header against
   `FRONTEND_URL` before the upgrade; a missing or unlisted Origin is rejected
   for both polling and WebSocket transports.
2. `ConnectWsAuthService.authenticate` calls the same Better Auth instance used
   by HTTP (`auth.api.getSession({ headers })`). Missing, invalid, revoked and
   expired sessions all return no session.
3. `OperixAuthService.getViewer` resolves the existing Operix identity, and any
   status other than `ACTIVE` rejects the handshake.
4. The socket is registered, joined to its private `user:<internalId>` room and
   answered with `connect:ready`.

No payload can assert identity: every event payload uses a closed whitelist and
unknown fields (including `userId`, `authorId`, `role`) fail validation. No
authentication secret is accepted from a query parameter. `connect:ready`
returns only the public user UUID, role, status and timing hints.

Per event, `ConnectWsAuthService.resolveActiveViewer` re-reads role/scope/status
from the database, so a stale handshake cannot authorize an action. The
application's global Better Auth guard also revalidates the session for every
gateway event as a second, independent check.

A rejected handshake is observable as an immediate disconnect without
`connect:ready`; the reason is intentionally generic and never leaks whether the
account exists.

## 5. Room-subscription security

- A client never names a Socket.IO room. It sends `connect:subscribe` with a
  public conversation UUID.
- `ConnectSubscriptionService.subscribe` runs
  `ChatAccessService.loadReadableConversation` — the same gate REST uses:
  participant row required, plus live Team membership/administration for TEAM
  channels.
- Missing conversation, non-participant and revoked Team member all return
  `404 CONNECT_CONVERSATION_NOT_FOUND`, so a socket cannot probe for private
  conversation existence.
- Rooms are per-conversation: `conversation:<publicUuid>`. The only other room is
  the personal `user:<internalId>` room, used solely for non-content
  `conversation:updated` signals (availability changes) and never for messages.
- A per-socket subscription cap (`CONNECT_MAX_SUBSCRIPTIONS_PER_SOCKET`) bounds
  memory abuse.

## 6. Presence state machine and thresholds

Presence is ephemeral and independent of account lifecycle.

| State     | Condition                                                                  |
| --------- | -------------------------------------------------------------------------- |
| `ONLINE`  | At least one registered connection was active within `presenceAwayAfterMs` |
| `AWAY`    | Connections exist, but every one is idle past `presenceAwayAfterMs`        |
| `OFFLINE` | No connection remains after `presenceOfflineGraceMs`                       |

- Activity is updated by `presence:heartbeat` and `presence:activity`.
- A sweep (every `CONNECT_MAINTENANCE_INTERVAL_MS`) performs the ONLINE↔AWAY
  transition and the delayed OFFLINE transition.
- `lastSeenAt` is written **only** on the OFFLINE transition, never on a
  heartbeat.
- `ChatPresenceVisibility.NOBODY` suppresses presence broadcasts; internal state
  is still tracked.
- Events carry `{ userId: publicUuid, status }` only. Connection counts, IPs,
  session ids and device details are never exposed.
- Presence transitions are delivered to the conversation rooms the user shares,
  not globally.

Defaults: away after 5 minutes, offline after a 30-second grace period. Both are
configurable through `CONNECT_PRESENCE_*`.

## 7. Multi-tab / multi-device behavior

Each user has a `Map<socketId, lastActivity>`. Consequences proven by tests:

- closing one tab keeps the user `ONLINE` while another connection exists;
- one active device keeps the user `ONLINE` even if other devices are idle;
- all connections idle → `AWAY`, never `OFFLINE`;
- a reconnect inside the grace window cancels the pending `OFFLINE`;
- one user may hold up to `CONNECT_MAX_CONNECTIONS_PER_USER` connections;
- typing is tracked per tab: a second tab starting does not re-announce, and one
  tab stopping does not clear the indicator while another tab still types.

## 8. Post-commit event delivery

`ConnectEventPublisher` is the single publisher. It is called strictly after the
transaction that produced the state:

| Mutation                                                              | Publisher call site               | Event                                            |
| --------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------ |
| `ChatMessageService.sendMessage` (new row only)                       | after `$transaction` resolves     | `message:created`                                |
| `ChatReadPositionService.markRead`                                    | after the atomic upsert           | `read:updated`                                   |
| `ChatReactionService.add/remove`                                      | after the committed upsert/delete | `reaction:changed`                               |
| `ChatConversationService.createDirectConversation` (new)              | after commit                      | `conversation:updated` to both users             |
| `ChatChannelService.create/join/addParticipant`                       | after commit                      | `conversation:updated {available:true}`          |
| `ChatChannelService.updateChannel` (name)                             | after commit                      | `conversation:updated {title}`                   |
| `ChatChannelService.removeParticipant/leave`                          | after commit                      | evict + `conversation:updated {available:false}` |
| `TeamService.transferMember` / `reassignTeamAdmin`                    | after commit                      | evict Team-channel rooms                         |
| `MemberService.updateMemberStatus` / `AdminService.updateAdminStatus` | after commit                      | disconnect the account                           |

Properties:

- a rollback cannot emit an event, because the publisher is never reached;
- a broadcast failure is logged and swallowed — the persisted row is already
  authoritative;
- reaction payloads are viewer-neutral (`{emoji,count}` only), so one broadcast
  cannot mislabel every other participant's `reactedByViewer`;
- new-message payloads always carry an empty reaction list;
- `message:send` over the socket returns the persisted message in the ack;
  REST sends publish the identical event shape.

## 9. Reconnect and REST recovery

`connectionStateRecovery` is deliberately **not** enabled; the REST cursor is the
recovery contract and also works across instances and longer outages.

On reconnect the client must:

1. re-authenticate (a fresh handshake; expired sessions are rejected),
2. re-subscribe each conversation (`connect:subscribe` re-runs access control),
3. fetch `GET /api/v1/connect/conversations/:id/messages?after=<lastSequence>`,
4. deduplicate by public message id or `clientMessageId`,
5. refresh read state from `GET /conversations/:id` (or the channel detail).

Integration evidence: with the socket closed, two messages persisted; after
reconnect the `after` cursor returned exactly those two messages, in order, with
unique ids. Socket.IO connection-state recovery is not relied on, and the
standard Redis adapter's lack of recovery support is therefore irrelevant to the
contract.

## 10. Revocation results

Account revocation:

- new connections are rejected because the handshake requires `ACTIVE`;
- `MemberService.updateMemberStatus` / `AdminService.updateAdminStatus` call
  `revokeUser` immediately after the status transaction commits;
- `revokeUser` emits `conversation:updated {available:false}` for every
  subscription, clears typing, then closes every socket;
- `ConnectMaintenanceService` revalidates every live socket's session and status
  on an interval (`CONNECT_SESSION_REVALIDATION_INTERVAL_MS`), then revokes;
- every event also re-resolves the viewer, so a revoked account cannot act even
  before the periodic sweep.

Integration evidence: deleting the session rows disconnected the socket on the
next revalidation and no later message reached it; suspending the account through
`MemberService.updateMemberStatus` disconnected the live socket immediately and a
new handshake was rejected.

Team revocation:

- `TeamService.transferMember` revokes the member's subscriptions to the old
  Team's channels after commit;
- `TeamService.reassignTeamAdmin` revokes the previous Admin's subscriptions for
  that Team after commit;
- `ChatChannelService.removeParticipant` / `leaveChannel` evict the affected
  socket from that conversation;
- a socket that remains subscribed still cannot read/write after losing access,
  because every action re-checks access.

Integration evidence: after a Team transfer, the member received
`conversation:updated {available:false}` and received no subsequent message
broadcast from the Team channel, while the historical participant row was
preserved.

**Exact limitation:** invalidation is in-process. It is prompt and synchronous on
this instance, but a second Node instance would keep its own rooms and would not
observe these hooks without a shared adapter/bus. With the current architecture
(multiple instances, no Redis) immediate cross-instance eviction is **not**
guaranteed. That is why distributed readiness is marked blocked, not accepted.

## 11. Team-channel ownership recovery (Phase 12)

Failure path: `ChatChannel.ownerId` is a participant and a Team member. If the
owner loses Team eligibility (transfer to another Team), the B2 read gate denies
the channel, so the owner cannot call `PATCH`, invite, remove or transfer
ownership — `transferOwnership` requires a readable conversation. The channel
keeps an owner who can no longer administer it.

Observations:

- `Team.adminId` can be reassigned, but the channel owner is independent.
- B2 has no moderation permission model. Granting automatic Super Admin or Team
  Admin ownership recovery would create a new privilege over private channels, so
  it was not invented.

Narrowly scoped proposal (not implemented, needs a product decision):

1. Add an explicit recovery permission, e.g. "recover orphaned Team-channel
   ownership", granted only to the Team's current Admin (and optionally Super
   Admin) **for TEAM-visibility channels of that Team only**.
2. The operation changes only `ChatChannel.ownerId` and the successor's participant
   role; it never reads message content and does not add the actor as a
   participant.
3. Audit the recovery in the activity log with the previous and new owner.
4. Keep PRIVATE channels and DMs out of scope entirely.

Until that decision exists, the limitation is documented and unchanged.

## 12. Resource protection

- `maxHttpBufferSize` bounds a single engine.io frame (64 KiB default).
- Per-user connection cap (10) rejects excess connections during the handshake.
- Per-socket subscription cap (200).
- Fixed-window per-user budgets: message send, typing and subscribe
  (60/120/120 per minute by default), plus a presence/activity budget.
- Nest's existing global HTTP throttler still applies to REST.
- Heartbeats are budgeted and cheap; a stale `lastActivity` cannot keep a user
  ONLINE.
- Slow consumers rely on Socket.IO's internal buffering and the 20-second ping
  timeout; there is no custom backpressure queue.

Persistent per-user rate limits would need a new table or enum value; that is
documented here and not implemented.

## 13. Notifications boundary

No notification is emitted. `ConnectEventPublisher` is the reusable post-commit
seam a later notification integration can call, and
`resolvePublicReference('CHAT_CONVERSATION', ...)` already returns a public
reference. Connect unread counts and the global notification bell remain
separate; no double counting is introduced.

Recommended later stage: Direct-Message notifications plus separately approved
mentions only, delivered from the same post-commit calls.

## 14. Verification

Disposable PostgreSQL 18 clusters on `127.0.0.1`, created from empty and deleted
afterwards. The shared Neon database and `.env.test.local` were never contacted
or modified.

| Gate                                | Command                                      | Result                           |
| ----------------------------------- | -------------------------------------------- | -------------------------------- |
| Prisma schema                       | `pnpm prisma:validate`                       | pass                             |
| TypeScript                          | `pnpm typecheck`                             | pass                             |
| ESLint                              | `pnpm lint`                                  | pass                             |
| Prettier                            | `pnpm format:check`                          | pass                             |
| Unit tests                          | `pnpm test:unit`                             | 124 suites / 1169 tests pass     |
| Build                               | `pnpm build`                                 | pass                             |
| Migrations                          | `pnpm prisma:deploy` from empty              | 25/25 applied                    |
| Real-time integration               | `tests/integration/modules/connect/realtime` | 19/19 pass                       |
| Connect REST integration            | `tests/integration/modules/connect`          | 14/14 pass                       |
| Non-task integration, fresh DB      | all suites except `modules/tasks`            | 20/20 suites, 133/133 tests pass |
| Task integration, separate fresh DB | `tests/integration/modules/tasks`            | 19/20 suites, 168/169 tests pass |

The single task failure is the known pre-existing date-sensitive
`tests/integration/modules/tasks/team-responsibility.spec.ts:498` (expected 2,
received 3), reproduced unchanged on its own fresh database. It is unrelated to
Connect and was not weakened. The task module is run separately because
pre-existing bulk-task tests count global users and become order-dependent when
every suite shares one database.

Real-time integration coverage (19 tests):

- handshake accepted with a valid session and the allowlisted Origin;
- handshake rejected without a cookie and from a non-allowlisted Origin;
- authorized subscription for both participants, denied for an unrelated Super
  Admin, arbitrary room names rejected;
- socket send delivered to the other participant with the persisted row in the
  ack;
- REST-originated message delivered over the socket;
- idempotent retry returns the original and the conflicting retry emits nothing;
- concurrent sends allocate distinct consecutive sequences;
- read-position and reaction broadcasts (viewer-neutral payload);
- typing broadcast, typing denial without a subscription, presence heartbeat;
- presence change on disconnect after the grace period;
- session deletion disconnects and stops delivery;
- account suspension disconnects immediately and blocks a new handshake;
- Team transfer evicts the channel subscription without deleting history;
- reconnect recovers missed messages with the REST `after` cursor.

New unit suites (9) cover presence transitions/multi-tab/idle/grace/visibility,
typing multi-tab and expiry, rate limiting, payload whitelists and identity
injection, handshake and per-event authentication, socket registry bookkeeping,
subscription authorization/limits/eviction, publisher payload shape, and
maintenance revalidation.

## 15. Deployment limitations and production prerequisites

Blocked until explicitly approved:

1. A long-lived Node host (not serverless) for the WebSocket upgrade. The
   repository contains `vercel.json` with cron definitions, and the production
   target is not documented as a persistent process, so this is unresolved.
2. A shared adapter/bus (Redis adapter plus a revocation bus) for more than one
   instance. Presence, typing, rooms and rate limits are per process.
3. Sticky sessions if the platform terminates HTTP and WebSocket separately.
4. A decision on whether connection-state recovery is needed once an adapter is
   introduced (the REST cursor remains the authoritative recovery path).

Until then the transport is safe for local development and a single-instance
deployment only. No production infrastructure was changed and no Redis code was
added.

## 16. Commit message

```
feat(connect): add authenticated real-time messaging and presence

Implement the CONNECT-B3 transport on the CONNECT-B2 REST foundation:

- Add a Socket.IO /connect namespace that authenticates the existing Better
  Auth session cookie, requires an ACTIVE account, and enforces the exact
  FRONTEND_URL Origin allowlist before the WebSocket upgrade.
- Authorize every subscription through ChatAccessService using a public
  conversation UUID; clients cannot name rooms and denials keep the
  privacy-safe 404 contract.
- Reuse ChatMessageService, ChatReadPositionService and ChatReactionService
  for all socket mutations, and acknowledge the persisted message with B2
  idempotency semantics.
- Publish message, read, reaction and conversation events only after the
  database transaction commits; a rollback cannot emit and a broadcast
  failure cannot invalidate the stored row.
- Add an ephemeral ONLINE/AWAY/OFFLINE presence machine with multi-tab and
  multi-device tracking, idle demotion, a disconnect grace period, and
  lastSeenAt persistence only on the OFFLINE transition.
- Add per-conversation typing indicators with automatic expiry and per-tab
  tracking; nothing is persisted.
- Revoke access promptly: account status changes disconnect live sockets,
  Team transfers and Admin reassignment evict affected channel rooms, and a
  periodic sweep revalidates every session as a backstop.
- Add per-process connection, subscription and event-rate limits plus
  engine.io payload/ping bounds.
- Keep recovered missed messages on the REST afterSequence cursor and
  document the single-instance limitation of presence, typing and rate
  limits.

Verified with 124 unit suites/1169 tests, 19/19 real-time integration tests,
20/20 non-task integration suites (133 tests), and the task module on its own
fresh database (168/169, one known pre-existing date-sensitive failure).

Refs: CONNECT-B3
```

## 17. Recommended next stage

1. Decide the production host and whether a Redis adapter is approved; only
   then add distributed fan-out, shared presence and cross-instance revocation.
   Re-run the Team-transfer and suspension tests against two instances.
2. Implement the remaining B2 gap deliberately: stale `chat_participant` /
   `chat_read_position` rows still grant nothing; decide whether to keep them as
   history or clean them on Team transfer, with an audit trail.
3. Add the approved notification integration (Direct Messages first) using
   `ConnectEventPublisher` and the `CHAT_CONVERSATION` public reference.
4. Decide the Team-channel ownership recovery permission described in section 11
   and implement it as its own corrective stage.
5. Add a persistent CI test database so the disposable-database preflight can run
   unattended.
