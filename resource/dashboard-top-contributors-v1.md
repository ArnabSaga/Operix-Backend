# Dashboard Top Contributors v1

Backend contract for the Top 3 Members panel of the Operix Dashboard.

- **Batch:** UI-D05-C3-B1 (implementation) → B2 (suite) → B2-E1 (disposable DB + execution)
- **Status:** implemented; unit-verified; **integration-verified against a real disposable PostgreSQL 18 database** (24/24 focused, 267/267 full integration)
- **Surface:** `GET /dashboard/top-contributors`
- **Scope:** backend only. No frontend component, no CSS, no schema change, no production source change in B2.

---

## 1. Ranking policy

| Field                          | Value                                                          |
| ------------------------------ | -------------------------------------------------------------- |
| `policy.key`                   | `COMPLETED_TASKS`                                              |
| `policy.version`               | `1`                                                            |
| `policy.minimumCompletedTasks` | `1`                                                            |
| Metric                         | number of eligible tasks completed inside the reporting window |

This is a **contribution-volume leaderboard**, not an employee performance score.

There is deliberately no percentage, no weighted composite, no productivity
coefficient, no task-difficulty model and no rating. None of those inputs exist
in the data model, and inventing weights would produce a number that looks
authoritative while being unfounded.

### Ordering (complete and deterministic)

1. `completedTasks` **DESC** — the ranking metric
2. `onTimeCompletedTasks` **DESC** — punctuality among equal volume
3. `revisionsRequested` **ASC** — fewer revision requests among equal volume and punctuality
4. `name` **ASC** — `localeCompare`, matching the existing workload-row convention
5. `publicId` **ASC** — byte-ordered (environment-independent), guarantees a total order

Steps 4 and 5 are deterministic tie-breaks, not performance judgements. Two
members with the same name still render in one fixed order on every request.

The limit of **3** is applied _after_ sorting the complete eligible population,
so a rank is never an artifact of a page boundary.

---

## 2. Contribution attribution

Credit belongs to the **member on the task's active assignment**
(`taskAssignment.unassignedAt === null`).

**`TaskStatusHistory.changedById` is deliberately not used.** On review approval
the status transition to `COMPLETED` is written by the reviewer, so that column
holds the reviewing Admin — attributing by actor would credit managers for
member work.

Why this attribution is stable:

- `task_assignment_one_active_per_task_idx` is a partial unique index on
  `("taskId") WHERE "unassignedAt" IS NULL`: exactly one active assignment per
  task, enforced by the database.
- Reassignment is only possible while a task is `PENDING` or `ASSIGNED`
  (`resolveAssignableTask`), and release requires `ASSIGNED`. Credit therefore
  cannot move after work has started or after completion.
- One completed task can never be credited twice. The aggregate additionally
  refuses to credit a task whose active-assignment list is not exactly one, so
  even a corrupted row cannot inflate two members.

A completed task with **no** active assignment (for example a historical import
row) is simply not attributed. It is never fabricated onto a member.

Revisions are attributed to the **submitter** (`submission.submittedById`),
matching the existing performance-module convention.

---

## 3. Role visibility matrix

|                                  | SUPER_ADMIN                 | ADMIN                                                                               | MEMBER                      |
| -------------------------------- | --------------------------- | ----------------------------------------------------------------------------------- | --------------------------- |
| `scope`                          | `ORGANIZATION`              | `TEAM`                                                                              | `SELF`                      |
| Candidate population             | every `MEMBER`-role account | `MEMBER` accounts whose `teamMembership.teamId` is in the viewer's authorized teams | the authenticated user only |
| Task scope predicate             | none                        | `teamId ∈ authorized team ids`                                                      | none (own responsibility)   |
| `entries`                        | 0–3 ranked                  | 0–3 ranked within the team                                                          | **always `[]`**             |
| `self`                           | `null`                      | `null`                                                                              | own contribution            |
| `rank` ever exposed              | yes                         | yes                                                                                 | **never**                   |
| Other members' names/ids exposed | yes (org)                   | yes (own team)                                                                      | **no**                      |

The candidate population reuses `buildPerformanceMemberScopeWhere` — the single
existing definition of "which MEMBER accounts may this viewer assess". The
leaderboard cannot drift away from the authorization rules the performance
module already enforces.

**A Member can never infer a ranking.** `entries` is empty and the `self` shape
has no `rank` field, so the payload cannot express "where you placed".

---

## 4. Reporting window and timezone

| Field                 | Value                                                           |
| --------------------- | --------------------------------------------------------------- |
| `window.key`          | `LAST_30_DAYS`                                                  |
| `window.days`         | `30`                                                            |
| `window.start`        | local business midnight, 29 days before today, converted to UTC |
| `window.endExclusive` | the captured request timestamp (`context.asOf`)                 |
| Timezone              | `OPERIX_BUSINESS_TIMEZONE` (default `Asia/Dhaka`)               |

`startOfZonedTrendWindow(days, now, timezone)` is reused, so the leaderboard
boundary is identical to the Completion Trend's 30-day boundary.

The window contains `days` local calendar days **including today's partial
day**. It is not 30 working days and not a rolling 720-hour span.

Verified conversion (asserted in unit tests): with `asOf = 2026-08-22T10:00:00Z`
in `Asia/Dhaka`, `window.start = 2026-07-23T18:00:00Z` — a local midnight, not a
UTC midnight.

The leaderboard has **no selector** and does not read or write
`DashboardTrendDays`. The trend chart keeps its independent 7/30/90 control.

---

## 5. Account status policy (D-3)

Eligible `ACTIVE`, `INACTIVE` and `SUSPENDED` member accounts are ranked when
they completed qualifying work in the window; `status` is returned so the UI can
distinguish historical contribution from a currently active contributor.

Authorization is never weakened to include an account: a member outside the
viewer's authorized scope stays excluded regardless of status.

---

## 6. Admin GLOBAL-task exclusion (D-2)

An Admin ranking counts only tasks with `teamId` inside the Admin's authorized
teams. GLOBAL/teamless tasks are excluded.

Rationale: the Admin Dashboard KPIs already count team-scoped work only. A
leaderboard that silently included work the rest of that dashboard cannot see
would make the two surfaces disagree.

A Super Admin reads every task, so GLOBAL work is included there.

**Known limitation:** a member's GLOBAL completions are therefore invisible to
their own Admin's leaderboard. This is a deliberate, reversible policy decision,
not a data error.

---

## 7. Revision tie-break semantics

`revisionsRequested` counts `TaskReview` events with `action = REQUEST_REVISION`
whose `reviewedAt` falls inside the window, attributed to
`submission.submittedById`, restricted by the same authorized task scope as the
completion query.

Explicitly:

- it is a **period-based review-event count**, so one task revised three times
  inside the window counts three times;
- it is **not** restricted to tasks completed inside that same window;
- it is **not** a weighted quality score and contributes nothing to the ranking
  unless volume and on-time counts are equal.

---

## 8. Response contract

`GET /dashboard/top-contributors` — no query parameters.

Guards: `ViewerContextGuard`, `AccountStatusGuard`, `OperixRoleGuard`.
Roles: `SUPER_ADMIN`, `ADMIN`, `MEMBER`.

```jsonc
{
  "role": "ADMIN",
  "context": { "asOf": "2026-11-29T14:05:00.000Z" },
  "window": {
    "key": "LAST_30_DAYS",
    "days": 30,
    "start": "2026-10-31T00:00:00.000Z",
    "endExclusive": "2026-11-29T14:05:00.000Z",
  },
  "policy": {
    "key": "COMPLETED_TASKS",
    "version": 1,
    "minimumCompletedTasks": 1,
  },
  "scope": "TEAM",
  "eligibleMemberCount": 7,
  "entries": [
    {
      "rank": 1,
      "memberId": "3f6c…-uuid",
      "name": "Rafiq Hasan",
      "status": "ACTIVE",
      "teamName": "Quality Control",
      "completedTasks": 12,
      "onTimeCompletedTasks": 11,
      "completedWithDeadline": 12,
      "revisionsRequested": 1,
    },
  ],
  "self": null,
}
```

`self` (MEMBER only): `completedTasks`, `onTimeCompletedTasks`,
`completedWithDeadline`, `revisionsRequested`. `rank` does not exist in this
shape.

`eligibleMemberCount` is the complete eligible population **before** the
three-place limit, so "3 of 7 members have qualifying work" is expressible
without exposing the other four.

### Never exposed

Internal `cuid`, email, phone, address, password/hash, session or authentication
data, task titles, task descriptions, raw submissions, review history, or any
per-task detail.

---

## 9. Query strategy

At most **three bulk queries**, no per-member loop, no N+1:

1. **Candidates** — `user.findMany` scoped by
   `buildPerformanceMemberScopeWhere(viewer)`; selects `id`, `publicId`, `name`,
   `status`, `teamMembership.team.name`.
2. **Completions** — `task.findMany` where `status = COMPLETED`,
   `completedAt ∈ [start, end)`, active assignment responsible member ∈
   candidates, plus the viewer's task-scope predicate. Selects `completedAt`,
   `dueAt` and the active assignment's `responsibleUserId`.
3. **Revision events** — `taskReview.findMany` where `action = REQUEST_REVISION`,
   `reviewedAt ∈ [start, end)`, `submission.submittedById ∈ candidates`, plus the
   same task-scope predicate on the related task.

Phases 2 and 3 run concurrently. If phase 1 returns no candidates, phases 2 and
3 are not issued at all.

Aggregation, eligibility, sorting, ranking and limiting all happen in the pure
calculator (`dashboard.calculator.ts`), which has no Prisma, no NestJS and no
clock access.

`workload.byMember` and `/performance/members` are never used as the ranking
population: both are paginated, and a rank read off a page is an inference
rather than a measurement.

---

## 10. Completed-at index limitation

`task.completedAt` has **no index**. This batch does not add one.

The new endpoint has the same query profile as the pre-existing
`buildMemberMonthlyThroughput` aggregate, which already performs an unindexed
`completedAt` range scan. The endpoint is not introducing a new class of query.

Expected scale behaviour, without invented benchmarks: cost grows with the
number of tasks completed in the 30-day window inside the authorized scope, plus
one row per active candidate member. For an organization whose monthly completion
volume is in the low thousands this is a bounded, indexed-by-scope scan
(`task.teamId` and `task.status` are indexed) rather than a full-table scan.

If real-data measurements show the completion scan dominating the Dashboard's
response budget, the correct follow-up is a separately authorised migration
adding `@@index([status, completedAt])` — beneficial to both this endpoint and
the existing monthly throughput. Adding it silently would violate this batch's
"no migration" rule.

---

## 11. Historical team-membership limitation

`TeamMember` is `memberId @unique` with `joinedAt` only. There is **no** `leftAt`
and no membership history table.

Consequences:

- Team-scoped rankings reflect **current** membership. A member who transferred
  appears in their new Admin's leaderboard for work they did anywhere in the
  window, and disappears from the previous Admin's.
- Membership at the time of completion cannot be reconstructed from the current
  data model.

Recording this as a known limitation is the honest option; silently implying
point-in-time accuracy would be false.

---

## 12. Unit and controller testing status (B1)

| Gate                   | Result                           |
| ---------------------- | -------------------------------- |
| `pnpm typecheck`       | pass                             |
| `pnpm lint`            | pass                             |
| `pnpm format:check`    | pass                             |
| `pnpm test:unit`       | **103 suites / 1023 tests** pass |
| `pnpm prisma validate` | pass                             |
| `pnpm build`           | pass                             |
| Dashboard subset       | **8 suites / 76 tests** pass     |

Suites:

- `tests/unit/dashboard/dashboard.top-contributors.spec.ts` — 27 tests: pure
  aggregation (attribution, unattributed tasks, double-credit guard, window
  boundaries both edges, on-time convention, deadline-less tasks, revision
  attribution and window, full tie-break chain incl. `publicId`, eligibility
  floor, ranking before limiting) and service behaviour (25-member population,
  timezone window instants, empty population issuing no contribution query,
  Admin team scope and GLOBAL exclusion, Super Admin GLOBAL inclusion, Member
  self-only payload, truthful zero, public ids, no sensitive fields, inactive
  status, out-of-window row ignored, revision query filters).
- `tests/unit/dashboard/dashboard.controller.spec.ts` — 4 tests: route path,
  guard chain, role metadata, single-argument forwarding.

---

## 13. Integration and security verification (B2 → B2-E1)

B2 added one suite and one test-support guard. B2-E1 provisioned a genuinely
disposable local database and **executed** the suite plus the whole existing
integration set. **No production source file was changed** — the B1
implementation passed every real-database assertion without a defect.

| File                                                                     | Kind                                                              |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `tests/integration/modules/dashboard/dashboard-top-contributors.spec.ts` | 24 integration tests (HTTP + service-level against real Postgres) |
| `tests/support/database/disposable-database-preflight.ts`                | fail-closed disposable-database guard                             |

### 13.1 Execution status — EXECUTED

| Milestone                        | Result                                        |
| -------------------------------- | --------------------------------------------- |
| Focused suite                    | **1 suite / 24 tests — all passing**          |
| Full integration suite           | **37 suites / 267 tests — all passing, 77 s** |
| Disposable database              | local PostgreSQL 18.1, own cluster, own port  |
| Production/schema changes needed | **none**                                      |

B2 originally reported this suite as `BLOCKED` because no isolated
`TEST_DATABASE_URL` existed and `.env.test.local` pointed at the owner's Neon
development database. B2-E1 resolved that without touching the owner database.

### 13.1.1 Disposable database provisioning

A previously established, explicitly labelled throwaway local cluster ("ENV02")
was found on this machine: PostgreSQL 18.1, its own `pgdata` under the
per-user temp directory, listening only on `127.0.0.1:55432`, with
`scram-sha-256` auth. It was stopped (after an interrupted shutdown left a stale
`postmaster.pid`, verified dead before removal) and restarted directly with
`postgres.exe`, leaving the scheduled-task definitions untouched.

The existing ENV02 database was **not** reused. It holds real records — 34
tables, 22 applied migrations, provisioned accounts — so it was treated as
protected.

Instead a **brand-new, empty database** was created on that cluster:

| Property                | Value                                       |
| ----------------------- | ------------------------------------------- |
| Server                  | local isolated cluster, `127.0.0.1` bounded |
| Database name           | `operix_b2_e1_disposable`                   |
| Identity fingerprint    | `13EF3BEB534D`                              |
| Owner development DB    | fingerprint `66DAF3AFF71A` — **different**  |
| Tables before migration | 0                                           |
| Users/tasks/teams       | 0 / 0 / 0                                   |

The owner development and production targets (Neon `neondb`) were never a
migration or test target. No shared remote server was created on or modified.

### 13.1.2 Migration target safety

`prisma.config.ts` loads `dotenv/config` and then reads
`process.env.DATABASE_URL`. Because dotenv does not override variables already
present in the process environment, a process-local `DATABASE_URL` wins. This
was verified empirically, not assumed:

```text
process.env.DATABASE_URL = '<sentinel>'  →  after dotenv/config  →  '<sentinel>'
```

`prisma migrate deploy` was therefore run with `DATABASE_URL` set **only for that
process** to the disposable database. `.env` and `.env.test.local` were not
modified. Result: `All migrations have been successfully applied` —
22 migrations, 34 tables, and the required index:

```sql
CREATE UNIQUE INDEX task_assignment_one_active_per_task_idx
ON public.task_assignment USING btree ("taskId")
WHERE ("unassignedAt" IS NULL);
```

### 13.1.3 Test-only correction found during execution

One test asserted `Date` semantics on the **HTTP** response. Over HTTP, `Date`
fields serialize to ISO strings, so `body.window.endExclusive.getTime()` failed
(`TypeError: ... is not a function`) — a harness defect, not a product defect.
The test now asserts `Date` semantics on the service result and asserts that the
HTTP payload carries the same instants as ISO strings. No assertion was weakened
and no production code was touched. After the correction: 24/24 passing.

### 13.2 Disposable-database preflight

`assertDisposableTestDatabase` refuses to proceed unless all three hold:

1. `TEST_DATABASE_URL` is present (`getTestDatabaseUrl` throws otherwise).
2. Its normalized identity (`scheme://host:port/path`) differs from
   `DATABASE_URL`. The suite supplies the developer `.env` `DATABASE_URL` for this
   comparison because nothing loads `.env` before Jest starts.
3. `OPERIX_DISPOSABLE_DATABASE_ACK` equals the exact database name. A name
   containing "test" is deliberately **not** accepted as evidence.

The suite additionally refuses to run when the target already contains any
`MEMBER` account, because its ranking assertions are absolute counts that would
otherwise be meaningless.

### 13.3 Database migration readiness

Executed. The disposable database received all 22 committed migrations via
`prisma migrate deploy` (`All migrations have been successfully applied`), giving
34 tables and the partial unique index the suite depends on:

```sql
CREATE UNIQUE INDEX "task_assignment_one_active_per_task_idx"
ON "task_assignment"("taskId")
WHERE "unassignedAt" IS NULL;
```

No new migration was authored. No migration reset was run anywhere.

### 13.4 What the suite asserts (verified executed results)

`SUPER_ADMIN` — organization ranking

- `scope: ORGANIZATION`, `self: null`, policy and window fields exact.
- Fixture: 26 MEMBER accounts, 25 with team-scoped completions plus one GLOBAL
  contributor; 21 members each with one completion; the top performer is named
  last alphabetically (`Zulu …`), so a name-ordered page of 20 could not produce
  the observed podium.
- Expected: `eligibleMemberCount = 26`, entries `[Outside Star 20, Zulu 9,
Self 5]`, ranks `[1,2,3]`, and the fourth contributor absent.
- Repeated requests return an identical `entries` array.
- `window.endExclusive === context.asOf` and `window.start ===
startOfZonedTrendWindow(30, context.asOf, 'Asia/Dhaka')`.

`ADMIN` — team isolation

- `scope: TEAM`; entries `[Zulu 9, Self 5, Peer 4]`; `eligibleMemberCount = 24`.
- The organization-wide number one (`Outside Star`, 20 completions, another
  team) is absent.
- `Peer` is `INACTIVE` and appears with `status: INACTIVE`.
- A second admin sees only their own single team member.
- GLOBAL inclusion difference is asserted numerically: org `26` − team `24` = 2
  (the GLOBAL contributor plus the other team).
- `?scope=ORGANIZATION&role=SUPER_ADMIN&teamId=…&memberId=…` is ignored; the
  response stays `TEAM` with the same entries.

`MEMBER` — privacy

- `scope: SELF`, `entries: []`, `self.completedTasks = 5`, no `rank` key.
- Serialized body contains no other member's name and not even the caller's own
  identifier.
- `?scope=ORGANIZATION` cannot widen the payload.
- An unrelated member with 20 completions does not change the self result.

Authentication and account status

- Unauthenticated → `401` with `AUTH_REQUIRED`.
- An authenticated but `INACTIVE` account → `403` with `ACCOUNT_INACTIVE`
  (status restored afterwards).

Assignment integrity

- A direct active assignment credits the responsible member.
- A task reassigned before work began credits the new member only; the historical
  member receives nothing.
- A completed task with only a historical assignment credits nobody.
- A `CANCELLED` task with a `completedAt` never counts.
- A second simultaneously active assignment is rejected by the partial unique
  index; the active count stays `1`.

Window and on-time semantics

- Completion 1 ms before the window start is excluded; exactly at the start and
  one day later are included; a future completion is excluded.
- Completion exactly at `dueAt` counts as on time; after `dueAt` counts as a
  completion only; a deadline-less completion is neither on time nor
  deadline-bearing. Result: `3 / 1 / 2`.

Revision attribution

- `REQUEST_REVISION` inside the window credits `submission.submittedById`; the
  reviewer receives nothing.
- Out-of-window revision excluded; in-window `APPROVE` excluded; a revision on a
  task outside the admin's team scope excluded.
- With equal volume and equal punctuality the member with fewer revisions ranks
  first, and a revision never increases `completedTasks`.

Ranking edges

- Zero eligible → `entries: []`, `eligibleMemberCount: 0`.
- One, two, three eligible → contiguous ranks `1`, `1..2`, `1..3`, no
  placeholders, alphabetical name ordering among equals.

Payload hygiene

- Entry keys are exactly `completedTasks, completedWithDeadline, memberId, name,
onTimeCompletedTasks, rank, revisionsRequested, status, teamName`.
- `memberId` equals the stored `publicId` and not the internal id.
- Serialized body matches neither `@operix.test`, `email`, `password`, `session`,
  nor any internal cuid.

### 13.5 Query and performance observations

Measured during the executed run (reported for the release record; not a
benchmark and not asserted against a tight threshold):

| Measure                             | Value                                  |
| ----------------------------------- | -------------------------------------- |
| Candidate MEMBER accounts           | 36                                     |
| In-window completions in scope      | 78                                     |
| In-window `REQUEST_REVISION` events | 2                                      |
| Database queries per request        | 3 (candidates, completions, revisions) |
| Completions/revisions concurrency   | concurrent (`Promise.all`)             |
| Observed request duration           | **9–10 ms**                            |
| Full integration suite runtime      | 77 s for 37 suites / 267 tests         |

`task.completedAt` remains unindexed. B2/B2-E1 added no index and no migration.
At 78 in-window completions the scan is not a demonstrated problem, so no
optimization is justified yet. If a real-data measurement later shows the
completion scan dominating, the correct follow-up is a separately authorised
`@@index([status, completedAt])`.

---

## 14. Remaining gaps

1. The disposable database lives in a local throwaway cluster inside the per-user
   temp directory. It is not a permanently provisioned CI service; a future run
   must re-verify identity and re-apply migrations before trusting it.
2. Historical team membership still cannot be reconstructed (see §11).
3. The Admin GLOBAL exclusion and the inactive-contributor display remain product
   decisions the owner may revisit (D-2, D-3).
4. `task.completedAt` is unindexed; not currently a measured bottleneck (§13.5).

## 15. Frontend readiness (B3)

**Backend contract: READY and now database-verified.** The response is strongly
typed, role-scoped, free of sensitive fields, and stable across repeated requests.
All 24 integration tests and the full 267-test integration suite passed against a
real PostgreSQL 18 database.

**Frontend B3: GO** for the backend dependency. Outstanding conditions are
product decisions, not backend risk:

- owner decisions D-5 (vertical ranked list vs literal 2-1-3 pedestal), D-6
  (1440 reflow), and D-7 (retire the four rainbow KPI accents) must be confirmed;
- B3 must consume `entries` for Admins/Super Admins and `self` for Members, and
  must not assume a rank exists for a Member.
