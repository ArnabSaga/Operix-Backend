# CONNECT-B4 - Advanced messaging search and reaction contract hardening

Date: 2026-12-14
Baseline commit: `8b94e02 feat(connect): implement authenticated real-time messaging and user presence` (CONNECT-B3)
Status: implemented locally, uncommitted, awaiting owner review. No Git write, no
shared-database write, no new migration, no frontend change.

## 1. Scope

In scope:

- a versioned, authorized message-search endpoint over the CONNECT-B1
  PostgreSQL full-text foundation;
- an audit of the CONNECT-B2/B3 reaction REST and real-time contracts, with
  corrections limited to genuine defects;
- unit and disposable-PostgreSQL integration coverage, including `EXPLAIN`
  evidence for the GIN index.

Out of scope and not implemented: Connect frontend, AI summaries, notification
delivery, file/voice/video, search over attachments, `pg_trgm` or any other
extension, Redis, distributed fan-out, retention or deletion behaviour.

## 2. Endpoint and contract

```
GET /api/v1/connect/search
```

Query parameters (all optional, validated by `SearchMessagesQueryDto`):

| Parameter        | Type                                | Notes                                                            |
| ---------------- | ----------------------------------- | ---------------------------------------------------------------- |
| `q`              | string, max 200                     | `websearch_to_tsquery('simple', ...)`; blank means no text query |
| `conversationId` | public UUID v4                      | also the channel identifier (see below)                          |
| `senderId`       | public UUID v4                      | unknown sender yields an empty page, never a 404                 |
| `from`           | ISO 8601 instant, inclusive         | compared to `createdAt` (UTC); no zone means UTC                 |
| `to`             | ISO 8601 instant, inclusive         | `from > to` is `400 CONNECT_SEARCH_RANGE_INVALID`                |
| `sort`           | `relevance` \| `newest` \| `oldest` | defaults to `relevance` with text, `newest` without              |
| `page`           | integer, min 1                      | offset pagination                                                |
| `limit`          | integer, 1-50                       | default 20                                                       |

Response:

```jsonc
{
  "data": [
    {
      "messageId": "uuid",
      "conversation": {
        "id": "uuid",
        "type": "DIRECT | CHANNEL",
        "title": "channel name or DM counterpart name",
        "channel": {
          "name": "string",
          "visibility": "ORGANIZATION | TEAM | PRIVATE",
          "team": { "id": "uuid", "name": "string" }, // or null
        },
        "counterpart": {
          "id": "uuid",
          "name": "...",
          "role": "...",
          "status": "...",
        },
      },
      "author": { "id": "uuid", "name": "...", "role": "...", "status": "..." },
      "excerpt": "plain text, max 240 characters plus ellipses",
      "sequence": "42",
      "createdAt": "2026-12-14T09:00:00.000Z",
      "relevance": 0.060793,
    },
  ],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 1,
    "totalPages": 1,
    "sort": "relevance",
    "query": "invoice",
  },
}
```

Contract notes:

- `relevance` is `null` whenever `q` is absent, because a filter-only browse has
  no rank; a fabricated `0` would be a lie.
- `excerpt` is built in TypeScript as collapsed plain text. No `ts_headline`,
  no `<mark>`, no database-authored HTML, so the client renders a React text
  node and never needs `dangerouslySetInnerHTML`.
- `sequence` is a decimal string; `BigInt` never reaches JSON.
- No internal cuid is serialized. `counterpart` is resolved in SQL from the
  viewer's side, so a DM hit cannot reveal the other endpoint's internal id.
- A channel is addressed by its conversation public UUID. CONNECT-B2 already
  returns a channel's `id` as the conversation UUID, so a second `channelId`
  parameter would create a duplicate id space for the same object.

## 3. Authorization architecture

The read grant is a predicate inside the same statement as the full-text match:

```sql
FROM chat_message m
JOIN chat_conversation c ON c.id = m."conversationId"
JOIN chat_participant p ON p."conversationId" = c.id AND p."userId" = $viewer
LEFT JOIN chat_channel ch ON ch."conversationId" = c.id
WHERE p."userId" = $viewer
  AND (
    c.type <> 'CHANNEL'
    OR ch."conversationId" IS NULL
    OR ch.visibility <> 'TEAM'
    OR EXISTS (
      SELECT 1 FROM team t
      WHERE t.id = ch."teamId"
        AND (t."adminId" = $viewer
             OR EXISTS (SELECT 1 FROM team_member tm
                        WHERE tm."teamId" = t.id AND tm."memberId" = $viewer))
    )
  )
```

Consequences:

- an unauthorized message is never a candidate, so it cannot influence a
  snippet, a count or a ranking;
- `total` is computed with the identical predicate, so an unauthorized count is
  not observable;
- TEAM channels require _live_ Team membership or Team administration, which is
  what revokes access after a transfer even though the historical participant
  row survives;
- ORGANIZATION discoverability is not read access: the participant join is
  still required;
- PRIVATE channels are participant-only, and a Super Admin has no bypass;
- the `conversationId` filter reuses `ChatAccessService.loadReadableConversation`,
  so an inaccessible id returns `404 CONNECT_CONVERSATION_NOT_FOUND` exactly
  like every other Connect read instead of an empty page that would confirm the
  id exists.

No message is fetched and filtered in application memory. There is no
`findMany` over `chat_message` in this feature.

## 4. Query construction and safety

`src/modules/connect/connect-search.query.ts` is pure and unit tested:

- `normalizeSearchFilters` trims text, parses and orders the date bounds,
  clamps paging, and resolves the effective sort.
- `buildSearchSql` assembles the statements from constant fragments only. Every
  caller value is a bound parameter (`Prisma.sql`), never string interpolation.
  A unit test builds a query with `' OR 1=1; DROP TABLE "chat_message"; --` and
  asserts the payload appears only in the parameter list.
- `extractSearchTerms` / `buildSearchExcerpt` produce the plain-text excerpt.
  The term class is `[\p{L}\p{M}\p{N}]` because Bengali vowel signs and
  conjuncts are combining marks (`\p{M}`); a letters-only class splits a Bengali
  word into fragments.
- `mapSearchResult` maps a row to the public contract and forces `relevance`
  to `null` when there is no text query, independent of driver behaviour.

Two statements run per request: the page and an exact `COUNT(*)::int` with the
identical `FROM`/`WHERE`. Both are required because offset pagination must
report a total, and `COUNT(*) OVER ()` would report `0` for an out-of-range page.
Hydration is a single statement, so there is no N+1.

Rate limiting uses the existing global `ThrottlerGuard` (`THROTTLE_TTL_MS`,
default 60 s; `THROTTLE_LIMIT`, default 100). No per-route budget was added,
because CONNECT-B3's rate limiter is Socket.IO-specific and the REST default
already applies to this route.

## 5. Full-text behaviour, verified

CONNECT-B1 created:

```sql
CREATE INDEX "chat_message_body_fts_idx"
ON "chat_message" USING GIN (to_tsvector('simple', "body"));
```

The search predicate is textually identical, so the planner can use the index.
Verified on a disposable PostgreSQL 18.1 cluster with 500 seeded rows:

```
-- default planner
Seq Scan on chat_message m
  Filter: (to_tsvector('simple'::regconfig, body) @@ '''needle'''::tsquery)

-- SET enable_seqscan = off (proves the expression matches the index)
Bitmap Heap Scan on chat_message m
  Recheck Cond: (to_tsvector('simple'::regconfig, body) @@ '''needle'''::tsquery)
  ->  Bitmap Index Scan on chat_message_body_fts_idx
        Index Cond: (to_tsvector('simple'::regconfig, body) @@ '''needle'''::tsquery)
```

A sequential scan at this size is the correct planner choice and was not forced
away in the search path. `enable_seqscan = off` is used only inside the
integration test, to answer "can this index serve this exact expression?".

Supported query forms (from `websearch_to_tsquery`): keyword, multiple
keywords (AND), quoted phrase, and the `or` / `-` operators. Case is folded.

Documented limitations of `simple` - do not claim otherwise:

- whole-word only: no prefix, substring or partial-word matching;
- no stemming, so `invoice` does not match `invoices`;
- no stop-word or synonym handling;
- no typo tolerance and no fuzzy ranking; `pg_trgm` is not installed and would
  need its own approved migration;
- ranking is raw `ts_rank`, not normalized to `[0,1]`, and is comparable only
  within one result set;
- only `chat_message.body` is indexed, so senders are filtered, not searched by
  name.

Bengali text is tokenized and matched correctly by `simple`
(`'মাসিক':1 'রিপোর্ট':2`), and is covered by a unit and an integration test.
Because there is no stemming, only whole word forms match.

## 6. Pagination semantics

Offset pagination with a deterministic tie-breaker (`createdAt`, then `id`).
For a static data set pages are disjoint and complete, proven by a 25-message
test that walks three pages. New messages inserted between page requests can
shift the window; clients that need a consistent snapshot should page `newest`
and deduplicate by `messageId`. The response has no opaque cursor, because the
existing Connect list endpoints use `page`/`limit` and inventing a second
pagination style was not required.

## 7. Reaction audit

Inspected: `ChatReactionService` (REST), `ConnectController` routes,
`ConnectEventPublisher.publishReactionChanged`, the Socket.IO payload whitelist,
and the B3 gateway (reactions are REST-only; there is no socket reaction event).

| Requirement                                        | Result                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Authorized users react to accessible messages      | Pass - `loadReadableConversation` + conversation-scoped message lookup                             |
| Unauthorized users cannot react                    | Pass - `404 CONNECT_CONVERSATION_NOT_FOUND` / `CONNECT_MESSAGE_NOT_FOUND`; integration tested      |
| No duplicate identical reaction                    | Pass - primary key `(messageId, userId, emoji)`; three concurrent adds stored one row              |
| Repeated removal safe                              | Pass - `deleteMany` no-op; no event when `count = 0`                                               |
| Counts accurate                                    | Pass - aggregated from committed rows, recomputed after each mutation                              |
| Concurrent mutations do not duplicate              | Pass - `ON CONFLICT DO NOTHING` via `createMany({ skipDuplicates: true })`                         |
| Post-commit events                                 | Pass - publish happens after the statement resolves; a failure is logged and cannot fail the write |
| Broadcast cannot mislabel `reactedByViewer`        | Pass - payload is viewer-neutral `{emoji,count}`; asserted by exact-equality integration test      |
| Deleted/inaccessible messages cannot be reacted to | Pass - no delete path exists; inaccessible message is `404`                                        |

Genuine defect corrected (one): `addReaction` previously used
`upsert(..., update: {})`, which cannot tell "inserted" from "already present",
so a duplicate add re-broadcast `reaction:changed {action: 'ADDED'}` for a state
that had not changed. It now uses `createMany({ skipDuplicates: true })` and
publishes only when `count > 0`, mirroring `removeReaction`. The response
contract is unchanged; the data model is unchanged.

No second reaction implementation was introduced, no event shape changed, and
the REST-only decision for reactions was preserved.

## 8. Tests

New unit suites (4, 51 tests):

- `tests/unit/connect/connect-search.query.spec.ts` - normalization, date
  bounds, paging clamps, parameter binding (injection payload), indexable
  full-text expression, authorization predicate presence, ordering and
  tie-breakers, identical count predicate, excerpt window/ellipsis/plain text,
  Bengali terms.
- `tests/unit/connect/search-dto.spec.ts` - validation of every parameter,
  unknown-parameter rejection, UUID v4 enforcement, sort and paging bounds.
- `tests/unit/connect/chat-search.service.spec.ts` - mapping, pagination meta,
  no internal-id leakage, privacy-safe 404 for an inaccessible conversation
  filter, unknown sender short-circuit, channel presentation.
- `tests/unit/connect/chat-reaction.service.spec.ts` - idempotent add/remove,
  single broadcast, actor-only `reactedByViewer`, cross-conversation rejection,
  non-participant denial.

New integration suite: `tests/integration/modules/connect/search.spec.ts`
(16 tests) covering same-Team Member search, cross-Team isolation, Admin
without a participant row, uninvited Super Admin against a private channel,
Team-transfer revocation, ORGANIZATION membership, snippet/count leakage
through a shared term, conversation/sender/date filters, both orderings,
phrase and multi-term queries, no-match and empty-query states, Bengali search,
25-message pagination, long-message excerpts, `EXPLAIN` index evidence, and
three-part concurrent reaction idempotency plus the real-time payload.

## 9. Verification results

All runs used throwaway PostgreSQL 18.1 clusters created from empty; the shared
Neon database and `.env.test.local` were never contacted or modified, and every
cluster was deleted afterwards.

| Gate                                         | Result                                            |
| -------------------------------------------- | ------------------------------------------------- |
| `pnpm prisma:validate`                       | pass                                              |
| `pnpm typecheck`                             | pass                                              |
| `pnpm lint`                                  | pass (0 errors, 0 warnings)                       |
| `pnpm format:check`                          | pass                                              |
| `pnpm test:unit`                             | **128 suites / 1220 tests pass**                  |
| `pnpm build`                                 | pass                                              |
| Migrations from empty                        | 25/25 applied (count unchanged; no new migration) |
| Connect integration (B2 + B3 + B4)           | **49/49 pass** (14 + 19 + 16)                     |
| Non-task integration, fresh DB               | **20/20 suites, 125/125 tests pass**              |
| `dashboard-top-contributors` alone, fresh DB | 24/24 pass                                        |
| Task module, own fresh DB                    | 168/169 pass                                      |
| `git diff --check`                           | clean                                             |

The single task failure is the pre-existing, date-sensitive
`tests/integration/modules/tasks/team-responsibility.spec.ts:498`
(expected 2, received 3), reproduced on its own fresh database and left
untouched.

## 10. Discovery: pre-existing cross-suite isolation defect

`dashboard-top-contributors.spec.ts` fails closed when the target database
already contains a MEMBER account. `kpi-workspace.spec.ts` leaves one `kpi-*`
MEMBER (and its admins) behind. Jest orders suites by file size, so adding the
B4 suite changed the order and the KPI suite now runs before the dashboard
suite, which then fails its precondition (24 tests).

This is not caused by CONNECT-B4 and was not "fixed" by loosening the guard:

- KPI suite alone, then dashboard suite, on a fresh database: reproduced the
  failure deterministically;
- connect suites (including B4), then dashboard suite, on the same database:
  dashboard passes 24/24, so the Connect suites leave no residue;
- the dashboard suite alone on a fresh database: 24/24.

The suites are therefore run in two groups, like the task module already is.
The underlying KPI cleanup defect needs its own corrective stage.

## 11. Remaining limitations and residual risks

1. Offset pagination is not a consistent snapshot; see section 6.
2. `simple` full-text is whole-word only; see section 5. No fuzzy, prefix,
   substring or cross-language stemming is implemented.
3. Exact `COUNT(*)` runs on every page. It is bounded by the authorized scope,
   but a very broad term in a large workspace costs two scans per request.
4. Search covers message bodies only; attachments, conversations and people are
   not searched.
5. `relevance` is raw `ts_rank` and is meaningful only for ordering inside one
   response.
6. No saved searches, no search analytics and no AI summary.
7. Reaction counts include reactions from users who have since lost access to a
   conversation. The rows are historical conversation data, and no cleanup
   policy has been approved; the same stale-row decision is already recorded in
   CONNECT-B3.
8. Pre-existing and unchanged: a Super Admin may create a TEAM channel for a
   Team they do not belong to and then cannot read its detail, because the TEAM
   read gate requires live Team eligibility. This is the same orphaned-owner
   class recorded in CONNECT-B3 section 11 and needs a product decision, not a
   silent code change.

## 12. Recommended next stage

1. Decide whether Connect search needs prefix/substring matching. If yes,
   approve a `pg_trgm` (or comparable) migration and rebuild the index; that is
   a schema decision, not an implementation detail.
2. Fix the KPI integration cleanup so the non-task suite can run unattended in
   one deterministic order.
3. Decide stale `chat_participant` / `chat_read_position` retention and the
   Team-channel ownership recovery permission (carried from CONNECT-B3).
4. Add Connect notification delivery (Direct Messages first) on top of
   `ConnectEventPublisher`.
5. Build the Connect frontend search surface against this contract, rendering
   `excerpt` as plain text.

## 13. Commit message

```
feat(connect): add authorized message search and harden reaction events

Implement CONNECT-B4 on the CONNECT-B1 full-text foundation:

- Add GET /api/v1/connect/search with text, conversation, sender, date-range,
  sort and page filters over websearch_to_tsquery('simple', body).
- Apply the CONNECT-B2 read grant as a join predicate inside the same statement
  as the full-text match, including live Team membership for TEAM channels, so
  unauthorized messages never become candidates or influence counts.
- Reuse ChatAccessService for the conversation filter to preserve the
  privacy-safe 404 contract, and return an empty page for an unknown sender.
- Return public UUIDs, decimal-string sequences, a plain-text excerpt and a
  null relevance for filter-only browsing; no internal ids and no HTML.
- Build the SQL only from constant fragments with bound parameters, and cap
  query length, page size and page number.
- Correct the reaction contract: publish reaction:changed only when the
  statement actually changed a row, using ON CONFLICT DO NOTHING instead of an
  upsert that cannot detect a duplicate add.

Verified with 128 unit suites/1220 tests, 49/49 Connect integration tests,
20/20 non-task integration suites (125 tests), and EXPLAIN evidence that the
GIN index serves the exact search expression.

Refs: CONNECT-B4
```
