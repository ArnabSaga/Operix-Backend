# Dashboard Top Contributors v1

Backend contract for the Top 3 Members panel of the Operix Dashboard.

- **Batch:** UI-D05-C3-B1
- **Status:** implemented, unit-verified, awaiting owner review and B2 integration tests
- **Surface:** `GET /dashboard/top-contributors`
- **Scope:** backend only. No frontend component, no CSS, no schema change.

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

## 12. Testing status

| Gate                   | Result                           |
| ---------------------- | -------------------------------- |
| `pnpm typecheck`       | pass                             |
| `pnpm lint`            | pass                             |
| `pnpm format:check`    | pass                             |
| `pnpm test:unit`       | **103 suites / 1023 tests** pass |
| `pnpm prisma validate` | pass                             |
| `pnpm build`           | pass                             |
| Dashboard subset       | **8 suites / 76 tests** pass     |

New suites:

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

## 13. Outstanding integration-test requirements (B2)

Requires an independently verified disposable `TEST_DATABASE_URL`. B1 did **not**
run integration suites and did **not** touch the owner's development database.

B2 must cover, against real Postgres:

1. `SUPER_ADMIN` → `scope: ORGANIZATION`, org-wide top 3.
2. `ADMIN` → `scope: TEAM`; another team's higher performer absent.
3. `MEMBER` → `scope: SELF`, `entries: []`, no other member name/id anywhere in
   the serialized body.
4. A GLOBAL task completion is excluded for an Admin and included for a Super
   Admin.
5. Cross-team member cannot appear even when they outscore everyone.
6. Window bounds equal `startOfZonedTrendWindow(30, now, tz)` for the configured
   timezone.
7. Reassignment before work begins moves the completion to the new responsible
   member.
8. A completed task with no active assignment contributes to nobody.
9. Payload contains no `email`, hash, internal cuid, task title or submission
   text.
10. An inactive member with qualifying work appears with `status: INACTIVE`.
