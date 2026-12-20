# Stage B4 Handoff — Voluntary Task Release

This record is the canonical description of Stage B4. It builds on `resource/stage-b-handoff.md` (B1), `resource/stage-b2-handoff.md` (B2) and `resource/stage-b3-handoff.md` (B3) and does not modify them. Read `resource/PRD.md`, `README.md` and those handoffs first.

Stage B4 is implemented locally and uncommitted. It adds no Prisma schema change and no migration; the migration count stays 22.

## 1. Scope

B4 adds one narrow, approved capability:

```text
The current responsible user may give back work they personally claimed,
while it is unstarted, non-recurring, and scoped GLOBAL or TEAM.
```

Release is **not** administrative reassignment. An administrator assigning a
Task to someone else remains a different operation with a different actor,
a different authority source and a different status outcome.

A released Task returns to the pool it came from. A GLOBAL Task becomes
organization-wide discoverable again; a TEAM Task becomes discoverable again by
the Team's current Members. Stage B-R1 completed that TEAM discovery path, so a
release is now always actionable rather than link-only.

## 2. Eligibility

`POST /api/v1/tasks/:taskId/release` is available to every authenticated Task
role. Ownership, not role, decides.

| Rule                     | Value                                                                |
| ------------------------ | -------------------------------------------------------------------- |
| Actor                    | `ACTIVE`, re-read inside the transaction                             |
| Current responsible user | exactly one active `TaskAssignment` with `responsibleUserId = actor` |
| Status                   | `ASSIGNED`                                                           |
| `startedAt`              | `null`                                                               |
| `recurrenceId`           | `null`                                                               |
| `scope`                  | `GLOBAL` or `TEAM`                                                   |
| `allowSelfClaim`         | `true`                                                               |

`src/modules/task/policies/task-release.policy.ts` is the single authoritative
implementation. `evaluateTaskRelease` is pure and is reused by the service;
`isCurrentResponsibleActor` encodes the ownership check.

### Claim provenance

`allowSelfClaim` is the provenance proof, and it is a real invariant:

| Writer                               | Effect on `allowSelfClaim`       |
| ------------------------------------ | -------------------------------- |
| `claimTask`                          | unchanged (stays `true`)         |
| `assignTask`                         | forced `false`                   |
| Assign Everyone child creation       | forced `false`                   |
| `createTask` with a responsible user | forced `false`                   |
| `updateSelfClaim`                    | only on `PENDING` and unassigned |

An active assignment on a Task whose `allowSelfClaim` is still `true` can
therefore only have come from a claim. This is why release needs **no new
column**: the existing field already carries the intended claiming policy, and
claim never destroys it. `tests/integration/modules/tasks/task-release.spec.ts`
pins the invariant across every writer so a future change to `assignTask`
cannot silently make provenance wrong.

`assignedById === responsibleUserId` is deliberately **not** used: an
administrator may direct-assign themselves to a GLOBAL Task, which produces the
same pair without a claim.

## 3. Excluded work

- Administratively assigned Tasks (`allowSelfClaim = false`).
- `IN_PROGRESS`, `SUBMITTED`, review states and terminal states.
- Recurring occurrences — a series owns `defaultResponsibleUserId`.
- `INDIVIDUAL` Assign Everyone children. A `PENDING` INDIVIDUAL Task would be
  claimable state the claim path never gated by scope, so release must not
  create it.
- Tasks held by another responsible user.

## 4. Transaction and concurrency

One `runSerializableTransaction`, in this order:

1. Re-read the actor (`ACTIVE`). A deactivated actor is refused even with a
   valid request snapshot.
2. Resolve the Task through `buildTaskReadScopeWhere(viewer, 'ORGANIZATION')`,
   the same read mode the detail endpoint uses, so a foreign TEAM Task is a
   masked `404`.
3. Require **exactly one** active assignment owned by the actor, else
   `403 TASK_NOT_RESPONSIBLE`.
4. Evaluate the release policy, else `409 TASK_RELEASE_NOT_ALLOWED` with
   `details.reason`.
5. Conditionally close the assignment
   (`updateMany where { unassignedAt: null }`, expecting one row).
6. Conditionally move `ASSIGNED → PENDING`
   (`updateMany where { id, status: ASSIGNED }`, expecting one row).
7. Append the fixed history row (`from ASSIGNED`, `to PENDING`,
   `notes: 'Task released.'`).
8. Write `TASK_RELEASED` Activity with no metadata.
9. Notify the Task owner when the releaser is not the owner.
10. Build the response from inside the transaction.

No custom locks were added. Serializable isolation plus two conditional
`updateMany` guards plus the partial unique active assignment index cover every
race:

| Race                     | Outcome                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------- |
| Release vs release       | One commits; the loser re-reads and gets `403`/`409`. Exactly one history, Activity and notification row. |
| Release vs claim         | Mutually exclusive states; release-first reopens the pool, claim-first blocks release.                    |
| Release vs reassignment  | One active row only; the loser gets a conflict.                                                           |
| Release vs start         | Both write `task`; the loser re-reads the committed status.                                               |
| Release vs completion    | Mutually exclusive (`IN_PROGRESS` vs `ASSIGNED`).                                                         |
| Release vs Team transfer | Different rows. The transferred Member keeps the assignment and may still release.                        |

## 5. API contract

| Condition                    | Result                                                    |
| ---------------------------- | --------------------------------------------------------- |
| Success                      | `200` + the updated Task (`PENDING`, `responsible: null`) |
| Repeated GLOBAL release      | `403 TASK_NOT_RESPONSIBLE` (still organization-readable)  |
| Repeated TEAM release        | `404 TASK_NOT_FOUND` (narrow access removed)              |
| Readable but not responsible | `403 TASK_NOT_RESPONSIBLE`                                |
| Foreign / nonexistent        | `404 TASK_NOT_FOUND`                                      |
| Non-releasable state         | `409 TASK_RELEASE_NOT_ALLOWED`                            |
| Lost race                    | `409 TASK_RELEASE_CONFLICT` / existing status conflict    |

There is no idempotent replay. A repeat never duplicates a side effect because
the responsibility check fails before any write. The route is explicitly
decorated `@HttpCode(200)`; `POST` would otherwise answer `201`.

## 6. Activity and notification privacy

- `TASK_RELEASED` metadata is absent on purpose. The releaser's identity is
  already `ActivityLog.actor`, and no internal user or Task database id is
  serialized into metadata.
- `TaskStatusHistory.notes` is the fixed string `Task released.`. No
  user-supplied reason exists in V1, so organization-visible history stays
  system-generated.
- Exactly one notification, to the Task owner, and none when the releaser is the
  owner. No email is sent.

## 7. Frontend

- `canReleaseTask` mirrors the backend policy clause for clause, including
  `allowSelfClaim === true` and an explicit `GLOBAL`/`TEAM` scope.
- Release appears only in the Task details action bar, next to Start, and never
  for administratively assigned work. Release and Reassign stay visibly
  separate operations.
- A confirmation dialog (`TaskReleaseDialog` → shared `ConfirmDialog`/`Modal`)
  is required; `pending` blocks both buttons so the mutation is single-flight.
- GLOBAL success refreshes the page in place, because the Task stays readable
  through organization visibility.
- TEAM success navigates to `/tasks?released=1` instead of refreshing. A former
  Member loses narrow read access the moment the assignment closes, so
  re-reading details or history would surface a misleading error. The list
  announces the release through its existing `role="status"` live region and then
  consumes the marker so the announcement is not repeated.
- Failures use privacy-safe copy and never leave a stale success state.

## 8. Verification

Re-verified after Stage B-R1 (the B4-only run was 101/978, 34/231, 125/759):

| Gate                | Result                 |
| ------------------- | ---------------------- |
| Backend unit        | 101 suites / 992 tests |
| Backend integration | 36 suites / 243 tests  |
| Frontend            | 126 files / 770 tests  |
| Prisma migrations   | 22 (unchanged)         |

Also passing: backend `lint`, `tsc --noEmit`, `prisma validate`, `build`,
`git diff --check`; frontend `lint`, `typecheck`, `test`, `build`.

Destructive integration tests ran only against a disposable local PostgreSQL
cluster reached through `TEST_DATABASE_URL`.

## 9. Deliberately unchanged

- Prisma schema, migrations, dependencies.
- `claimTask`, `assignTask`, recurrence generation, reviewer authority, bulk
  creation, Stage A scope policies.
- B1 Global discovery/redaction, B2 Admin Global claiming, B3 Assign Everyone.
- The Stage A seven production-risk sign-offs.

## 10. Known limitations

- Administrative assignment remains one-way for the assignee: only an
  administrator can reassign or unassign that work. Giving it back is an
  administrative decision, not a voluntary release.
- Recurring occurrences are not individually releasable; the series owns the
  responsible user.
- A released Task keeps its `dueAt`, so an overdue released Task remains overdue
  but is no longer attributed to the previous responsible user.
- A released TEAM Task is discoverable only by the Team's current Members. A
  former Member who released it can no longer see it, and a Teamless or foreign
  Member never could. This is the intended pool boundary, not a missing feature.
- `tests/unit/shared/serializable-transaction.spec.ts` now pins the raw
  `40001` / `40P01` / `TransactionWriteConflict` retry contract and the
  non-retryable paths. The helper itself was not changed.
