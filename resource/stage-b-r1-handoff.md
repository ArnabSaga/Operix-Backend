# Stage B-R1 Handoff — Discovery & Release Hardening

This record is the canonical description of Stage B-R1. It builds on
`resource/stage-b-handoff.md` (B1), `stage-b2-handoff.md` (B2),
`stage-b3-handoff.md` (B3) and `stage-b4-handoff.md` (B4). Read `resource/PRD.md`,
`README.md` and those handoffs first.

Stage B-R1 is implemented locally and uncommitted. It adds no Prisma schema
change, no migration and no dependency. The migration count stays 22.

## 1. Scope

B-R1 resolves the confirmed findings of the Stage B-R0 audit without widening
administrative authority:

| Finding | Resolution                                                                     |
| ------- | ------------------------------------------------------------------------------ |
| F-1     | TEAM Open Claim discovery was link-only; it is now a real list and detail path |
| F-5     | Shared `Modal` had no focus management or focus trap                           |
| F-3/F-4 | Stale B1 status lines and overstated "available pool" wording                  |
| F-2     | `TASK_RELEASED` was missing from the Activity metadata allowlist               |
| F-6     | `?released=1` could replay its announcement                                    |
| F-7     | Release HTTP test used literal action strings                                  |

## 2. TEAM Open Claim discovery

The pool is a dedicated read predicate, not a widening of
`buildTaskScopeWhere` or of any mutation policy:

- `buildTaskDiscoveryScopeWhere(viewer)` in
  `src/modules/task/policies/task-scope.policy.ts`.
- `TASK_CLAIM_POOL_WHERE` — the exact mutation preconditions, shared by the
  list filter, the list discovery predicate and the detail fallback.

| Viewer        | Pool                                                                  |
| ------------- | --------------------------------------------------------------------- |
| `MEMBER`      | organization-wide GLOBAL **plus** the current Team's TEAM Open Claims |
| Teamless      | GLOBAL only                                                           |
| `ADMIN`       | GLOBAL only                                                           |
| `SUPER_ADMIN` | unchanged                                                             |

Open Claim = `scope` `GLOBAL` or `TEAM`, `status = PENDING`,
`allowSelfClaim = true`, `recurrenceId = null`, no active `TaskAssignment`.

Team membership is resolved through the `TeamMember` relation on every request.
The viewer's `scope.teamId` is deliberately ignored, so a removed or transferred
Member loses discovery immediately.

`GET /api/v1/tasks?claimable=true` on the public controller
(`visibility = ORGANIZATION`) selects the pool and keeps server-side pagination
and `meta.total`. The frontend Available view no longer pins `scope=GLOBAL`.

Detail reads fall back to the same predicate only when the normal read scope
fails and only for `ORGANIZATION`. The fallback response is **discovery-only
redacted**: `completionNote`, `reminder` and every `employeeId` presented in the
response (owner, responsible, reviewer) are `null`. There is no fallback for
`NARROW` reads, exports, Ask Operix, attachments or Task history.

The TEAM discovery detail page shows the decision facts and the Claim action; it
does not render the Submissions, Attachments or Activity History panels, because
the backend does not grant those reads. GLOBAL discovery keeps its existing
full workspace.

## 3. Authority boundary

Discovery grants read only. It does not grant definition editing, assignment,
review, completion, release, attachment mutation, history, export or Ask Operix.
An ADMIN gains no TEAM self-claim path: the discovery predicate is GLOBAL-only
for ADMIN, and `canRoleClaim` / `buildClaimantWhere` are unchanged.

Once a Task leaves the pool (assigned, started, completed, cancelled, disabled or
recurring) discovery-only access ends immediately.

## 4. Activity metadata

`TASK_RELEASED` is registered in `activityMetadataAllowlist` with an empty set.
Any unexpected field is dropped; an unregistered action still fails closed. The
B4 writer continues to supply no metadata.

## 5. Dialog accessibility

Shared `Modal` now:

- moves initial focus inside the dialog (`data-autofocus` wins, then a child's
  `autoFocus`, then the first focusable element);
- wraps Tab and Shift+Tab at the dialog edges;
- restores focus to the trigger on close;
- keeps Escape and backdrop-close behaviour.

`ConfirmDialog` marks Cancel as `data-autofocus` and refuses a confirm call while
`pending`, so a destructive action cannot be submitted twice. No dialog library
or dependency was added.

## 6. Frontend hygiene

- `TaskList` consumes `?released=1`, announces it once, then replaces the URL
  with `/tasks`.
- Available empty-state copy covers Global and Team work.
- The release HTTP test uses `TASK_ACTIVITY.TASK_RELEASED` and
  `TASK_NOTIFICATION.TASK_RELEASED` instead of literals.

## 7. Verification

| Gate                | Result                 |
| ------------------- | ---------------------- |
| Backend unit        | 101 suites / 992 tests |
| Backend integration | 36 suites / 243 tests  |
| Frontend            | 126 files / 770 tests  |
| Prisma migrations   | 22 (unchanged)         |

Also passing: backend `lint`, `tsc --noEmit`, `prisma validate`, `build`,
`git diff --check`; frontend `lint`, `typecheck`, `test`, `build`.

Destructive integration tests ran only against a fresh disposable local
PostgreSQL cluster reached through `TEST_DATABASE_URL`, which was removed after
the run.

## 8. Deliberately unchanged

- Prisma schema, migrations, dependencies, frozen AI behaviour.
- Stage B1 Global discovery and redaction, Stage B2 Admin Global claiming,
  Stage B3 Assign Everyone and reviewer policy, Stage B4 release logic.
- The seven unsigned Stage A production-risk sign-offs.
- Flexible Recurrence and To-do Conversion stay unimplemented.

## 9. Known limitations

- Discovery applies to one Team per Member (`TeamMember.memberId` is unique).
- A released TEAM Task is discoverable by the Team's _current_ Members, so the
  releaser can see and re-claim it while they remain in the Team.
- The Available view cannot show an INDIVIDUAL Task; it never could and this
  stage does not change that.
- The shared dialog keeps no focus sentinel; Tab wrapping is implemented with a
  document keydown guard, which is sufficient for a single open dialog.
