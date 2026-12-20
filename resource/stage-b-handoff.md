# Stage B1 Handoff — Safe Global Task Discovery

Status: implemented locally, uncommitted. Stage B2–B4 are not authorized.

Superseded: this document records the Stage B1 baseline only. Stage B2, B3 and B4
were subsequently authorized and completed — see `stage-b2-handoff.md`,
`stage-b3-handoff.md` and `stage-b4-handoff.md`. Stage B-R1 then finalized TEAM
Open Claim discovery (see `task-global-distribution-api.md`, "TEAM Open Claim
discovery"). Nothing below is a statement about the current working tree.

Baseline preserved: backend `e762201`, frontend `77a5c86`.

This document records the canonical Stage B1 decisions. Stage A release-risk
sign-offs in `stage-a-risk-signoff.md` remain separate and unsigned.

## 1. Scope

B1 delivers read-only Global Task discovery:

- GLOBAL Task discovery for every active authenticated user, including Teamless
  Members.
- Field-safe response mapping for organization-only viewers.
- Global Board views on the Tasks page.
- Usable GLOBAL distribution notification deep links (`/tasks/{publicId}`).

Explicitly out of scope (unauthorized): Admin Global claiming (B2), Assign
Everyone (B3), release/unclaim (B4), Flexible Recurrence, To-do Conversion.

## 2. Approved product contract

| #   | Decision                                     | Approved behaviour                          |
| --- | -------------------------------------------- | ------------------------------------------- |
| D1  | `description`, `remarks`                     | visible to organization-only Global viewers |
| D2  | `completionNote`                             | `null`                                      |
| D3  | `owner.employeeId`, `responsible.employeeId` | `null`; `designation` stays                 |
| D4  | embedded `recurrence` summary                | visible; series endpoints stay narrow       |
| D5  | `reminder`                                   | `null`                                      |
| D6  | history transitions, actor, timestamp        | visible                                     |
| D7  | history `notes`                              | visible while exclusively system-generated  |
| D8  | `scheduledStartAt`                           | visible                                     |
| D9  | `Available` view                             | MEMBER only in B1                           |
| D10 | `assignedMemberId` → `responsibleUserId`     | corrected in B1                             |

A GLOBAL Task becomes discoverable immediately upon creation. Distribution
timing governs notification delivery only; it never gates visibility or
claiming.

## 3. Read authorization

`buildTaskScopeWhere` is unchanged and remains the single narrow predicate.

```ts
type TaskReadVisibility = 'NARROW' | 'ORGANIZATION';
```

- `buildTaskReadScopeWhere(viewer, visibility)` adds
  `{ scope: GLOBAL, teamId: null }` to the narrow predicate, and only for
  `ORGANIZATION`.
- `buildTaskListWhere(viewer, query, now, visibility = 'NARROW')` honours the
  mode, but widens **only** when `visibility === 'ORGANIZATION'` **and**
  `query.scope === GLOBAL`. A GLOBAL DTO value alone can never widen anything.
- `TaskController` is the only caller that passes `'ORGANIZATION'` (list,
  detail, history).
- `AssistantService` and `ExportService` pass nothing and stay `NARROW` with
  zero edits to the frozen AI code.
- `listTasks` binds one `where` object to both `findMany` and `count`, so
  `meta.total` can never be computed from a different scope than the page.

Consequences:

- `GET /tasks` without `scope` stays narrow (My Tasks / Accessible Tasks).
- `GET /tasks?scope=TEAM` and `?scope=INDIVIDUAL` stay narrow.
- `GET /tasks?scope=GLOBAL` becomes organization-wide for the controller.

Mutation authorization is untouched: `updateTask`, `assignTask`,
`updateSelfClaim`, `claimTask`, `startTask`, `completeTask` still use
`buildTaskScopeWhere` and keep their existing `403`/`404` behaviour.

## 4. Redaction

`shouldRedactTask(task, context)` returns `true` only when **all** hold:

1. the read used `ORGANIZATION`,
2. the Task `scope` is `GLOBAL`,
3. the viewer is not the Super Admin,
4. the viewer is not the Task owner,
5. the viewer is not the current Responsible User,
6. the viewer is not the current Team Admin (defensive; GLOBAL is Teamless).

TEAM and INDIVIDUAL responses are never redacted. `mapTaskResponse` keeps its
two-argument form for mutation responses, so those payloads are byte-identical
to before B1.

`taskSelect` gained three internal identity fields — `createdById`,
`team.adminId`, `assignments[].responsibleUserId` — consumed only by the
classifier. Responses still expose public UUIDs only; a shape test fails if an
internal identifier or the classification fields leak.

## 5. Frontend contract

`TaskView = 'ACCESSIBLE' | 'MY' | 'AVAILABLE' | 'ALL_GLOBAL'`.

| Role        | Views                                             | Default          | Query     |
| ----------- | ------------------------------------------------- | ---------------- | --------- |
| MEMBER      | My Tasks, Available, All Global                   | My Tasks         | see below |
| ADMIN       | Accessible Tasks, My Tasks, All Global            | Accessible Tasks | see below |
| SUPER_ADMIN | existing ALL/TEAM/GLOBAL/INDIVIDUAL + Team picker | All scopes       | unchanged |

- My Tasks (MEMBER): no `scope` (narrow set, unchanged).
- My Tasks (ADMIN): `responsibleUserId = viewer.userId`.
- Accessible Tasks (ADMIN): no `scope`, no `responsibleUserId`.
- Available (MEMBER): `scope=GLOBAL&claimable=true&status=PENDING`.
- All Global: `scope=GLOBAL` with the remaining compatible filters.

View switching resets the page to 1, clears `teamId` / `responsibleUserId`, pins
`status` for Available, and remounts the filter form (`key={view}`) so the draft
cannot stay stale. `useTasks` keeps its request-id guard, so a superseded
response can never paint the new view. Claim ignores repeat submissions while a
request is in flight, refreshes on both success and `409`, and announces the
result through an `aria-live` region. The `409` message never names the winner.

## 6. Files

Backend: `task-scope.policy.ts`, `task-query.ts`, `task.select.ts`,
`task.mapper.ts`, `task.service.ts`, `task.controller.ts`,
`list-task-query.dto.ts`, `resource/task-global-distribution-api.md`,
`resource/stage-b-handoff.md`.

Frontend: `task.types.ts`, `use-tasks.ts`, `TaskFilters.tsx`,
`TaskList.tsx`, `TaskList.module.css`, `TaskFilters.module.css`,
`permissions.ts`.

`task.interface.ts` was listed in the B0 inventory but needed no change: the
response shape and the nullable contracts are unchanged.

Not modified: the frozen AI stack, assignment, Team mutation, reviewer,
recurrence, bulk assignment, exports, dashboard, activity, performance,
submission, review, inventory, `prisma/**`.

## 7. Verification anchors

- `tests/unit/task/task-query.spec.ts` — visibility plumbing and claim predicate.
- `tests/unit/task/task-visibility.spec.ts` — classifier truth table, redaction
  matrix, no-internal-id shape.
- `tests/unit/task/task.service.spec.ts` — NARROW default, list/count parity,
  export narrowness, list/detail redaction consistency.
- `tests/integration/modules/tasks/global-task-visibility.spec.ts` — role matrix,
  foreign isolation, redaction, history, mutation compatibility, Available
  counts, scheduled distribution, deep link, Team Admin transfer, single-winner
  claim.
- `tests/integration/modules/assistant/ask-operix-global-scope.spec.ts` — Ask
  Operix cannot widen a `scope=GLOBAL` planner request.
- Frontend: `task-list-query.test.ts`, `TaskFilters.test.tsx`,
  `TaskList.test.tsx`, `permissions.test.ts`.

Integration tests must run against a disposable PostgreSQL via
`TEST_DATABASE_URL`; never a shared, staging or production database.

## 8. Remaining B1 risks

- The Global Board adds a second way to reach GLOBAL Tasks; every other feature
  that reads Tasks deliberately stays narrow, so operators may see less in
  Exports and Ask Operix than on the board. This is intentional.
- History `notes` visibility depends on the invariant that only system text is
  written there. If a future change persists user free text into
  `TaskStatusHistory.notes`, that field must move to the redacted column.
- Admin Global claiming, Assign Everyone and release were unimplemented when B1
  was written. All three were later authorized and completed in B2, B3 and B4;
  see their handoffs for the current contract.
