# Stage B2 Handoff — Admin Global Participation and Explicit Assignment Strategy

This record is the canonical description of Stage B2. It builds on `resource/stage-b-handoff.md` (Stage B1) and does not modify it. Read `resource/PRD.md`, `README.md`, and `resource/stage-b-handoff.md` first.

Stage B2 is implemented locally and uncommitted. It adds no Prisma schema change and no migration; the migration count stays 22.

## 1. Objective

Stage B1 made organization-wide GLOBAL Tasks readable by every active user but kept claiming Member-only. Stage B2 lets an Admin participate in GLOBAL execution without granting administrative Task authority, and makes creation intent explicit.

```text
Admin claim GLOBAL     → execution participation only
Admin claim TEAM/INDIVIDUAL → forbidden
Creation intent        → DIRECT_ASSIGN or OPEN_CLAIM
```

## 2. Admin claim authority

`POST /api/v1/tasks/:taskId/claim` is available to `ADMIN` and `MEMBER`. `SUPER_ADMIN`
self-claim remains disabled at the route guard and is refused again in the service.

Role reach is expressed by `canRoleClaim(role, scope)` in
`src/modules/task/policies/task-claim.policy.ts`:

```text
MEMBER      → every scope reachable under Stage A
ADMIN       → GLOBAL only
SUPER_ADMIN → never
```

The ADMIN branch resolves the Task visibility-first:

```ts
tx.task.findFirst({
  where: {
    AND: [{ publicId }, buildTaskReadScopeWhere(viewer, 'ORGANIZATION')],
  },
});
```

This is the same read predicate as `GET /api/v1/tasks/:taskId`. An inaccessible private Task
and a nonexistent Task both never load a row and both return `404 TASK_NOT_FOUND`. A readable
but ineligible TEAM or INDIVIDUAL Task returns `403 FORBIDDEN`. The MEMBER query, its foreign
Team `403`, and its conflict codes are byte-identical to Stage A.

The claimant is re-read inside the serializable transaction with
`buildClaimantWhere(viewer, task)`: `role`, `status` and, for Members, current Team membership.
A stale request snapshot therefore cannot authorize a claim after a demotion, deactivation or
Team removal. Claim authorization uses the row's `scope`, never `teamId === null`.

Intentional asymmetry: a Member claiming a foreign TEAM Task still receives `403`, while an
Admin receives the privacy-masked `404`. Aligning MEMBER to `404` would change accepted Stage A
behaviour and is out of B2 scope.

### Status-code matrix

| Viewer / Task | Nonexistent          | GLOBAL eligible | GLOBAL disabled / recurring / assigned / not PENDING | TEAM or INDIVIDUAL readable                   | TEAM or INDIVIDUAL unreadable |
| ------------- | -------------------- | --------------- | ---------------------------------------------------- | --------------------------------------------- | ----------------------------- |
| `ADMIN`       | `404 TASK_NOT_FOUND` | `201`           | `409` (existing code)                                | `403 FORBIDDEN`                               | `404 TASK_NOT_FOUND`          |
| `MEMBER`      | `404`                | `201`           | `409`                                                | Stage A behaviour (in-Team `201`, else `403`) | `403`                         |
| `SUPER_ADMIN` | `403` at guard       | `403`           | `403`                                                | `403`                                         | `403`                         |

## 3. Admin does not gain administrative authority

`resolveTaskMutationAuthority` is untouched. An Admin who claimed GLOBAL work gains no
definition edit, reassignment, self-claim configuration, distribution management or reviewer
authority. Distribution reschedule/cancel remains Super Admin or creator only. Integration tests
assert these denials and that rejected mutations write nothing.

## 4. Attachment participation

`TASK_ATTACHMENT_AUTHORITY.RESPONSIBLE_ADMIN_GLOBAL` was added in
`src/modules/task/policies/task-attachment.policy.ts`, granted only when
`role === ADMIN && scope === GLOBAL && responsibleUserId === viewer.userId`. It is deliberately
distinct from `OWNER_ADMIN` so administrative authority can never be inferred.

The new authority travels the same lane as `RESPONSIBLE_USER`:

- same lifecycle window (`PENDING`, unstarted `ASSIGNED`, `IN_PROGRESS`);
- same post-`SENT` GLOBAL exception (now `responsibleUserGlobalException`);
- same uploader-scoped deletion, enforced through one shared predicate
  `isUploaderScopedAttachmentAuthority` used by `task-attachment.service.ts`.

Deleting another uploader's attachment returns `403` before any `TaskAttachment`,
`FileAsset` or storage deletion, and before storage destroy. Capacity, file integrity and
cleanup rules are unchanged. TEAM and INDIVIDUAL behaviour is unchanged.

## 5. Explicit assignment strategy

`CreateTaskDto.assignmentStrategy` is an optional TypeScript-only enum:

```text
DIRECT_ASSIGN → responsibleUserId required, allowSelfClaim absent or false
OPEN_CLAIM    → no responsibleUserId, no recurrence, allowSelfClaim absent or true
```

Contradictions are rejected with `400 INVALID_TASK_ASSIGNMENT_STRATEGY` before any database
write. When the field is omitted, the previous derivation runs unchanged, including the
documented legacy coercion of a GLOBAL one-time payload with `allowSelfClaim: false` and no
Responsible user into Open Claim.

Persistence is unchanged: the strategy maps onto `status` + `allowSelfClaim`, and the
one-active-responsible invariant is untouched. Bulk creation and recurrence generation do not
accept or use the field.

## 6. Frontend

- `canClaimTask` permits `ADMIN` only when `task.scope === 'GLOBAL'` and every existing
  precondition holds; `SUPER_ADMIN` remains excluded.
- `canSeeAvailableTasks` includes `ADMIN`; the Admin view switcher is
  `Accessible Tasks | My Tasks | Available | All Global`.
- `TaskForm` exposes an explicit `Direct Assign` / `Open Claim` control. Default is
  `Open Claim`. Selecting a Responsible user switches to `Direct Assign`; choosing Open Claim
  clears the assignee. Recurrence forces `Direct Assign` and disables Open Claim.
  `buildAssignmentPayload` is the single mapping, so a contradictory payload cannot be emitted.
- The `Assign Everyone` bulk workflow is unchanged; its authorization expansion is Stage B3.
- Global Direct Assign to an Admin remains API-only. The Admin-capable GLOBAL assignee picker
  is a separately approved enhancement, explicitly not part of B3.
- Creator claim notifications use role-neutral wording (`"<title>" was claimed.`).

## 7. Verification

| Gate                | Result                |
| ------------------- | --------------------- |
| Backend unit        | 96 suites / 912 tests |
| Backend integration | 30 suites / 199 tests |
| Frontend            | 122 files / 729 tests |
| Prisma migrations   | 22 (unchanged)        |

New integration suites:

- `tests/integration/modules/tasks/global-admin-claim.spec.ts` — privacy matrix, MEMBER and
  SUPER_ADMIN behaviour, no partial writes, neutral notification, no administrative authority,
  claim → start → DIRECT complete, ADMIN×ADMIN and ADMIN×MEMBER races.
- `tests/integration/modules/tasks/global-attachment-admin.spec.ts` — own vs foreign uploader,
  before/after SENT, lifecycle lock, TEAM/INDIVIDUAL unchanged.
- `tests/integration/modules/tasks/assignment-strategy.spec.ts` — explicit strategy persistence,
  contradiction rejection, legacy compatibility.

The Stage B1 suite `global-task-visibility.spec.ts` was minimally updated: the single
"ADMIN claim → 403" assertion now proves ADMIN reaches eligibility and receives the existing
`409 TASK_SELF_CLAIM_DISABLED` conflict. Discovery, redaction and export isolation assertions
are unchanged.

Integration tests ran only against a fresh, isolated, disposable PostgreSQL instance via
`TEST_DATABASE_URL`.

## 8. Deliberately unchanged

- Prisma schema, migrations and dependencies.
- `buildTaskScopeWhere`, export, Ask Operix, dashboard, activity, notifications module.
- Recurrence services, bulk services/controller, submission/review.
- Stage A risk sign-offs (still unsigned).
- `resource/stage-b-handoff.md`.

## 9. Known limitations

- Global Direct Assign cannot select an Admin from the UI; the API accepts any ACTIVE user.
- Legacy create requests that omit `assignmentStrategy` keep the old ambiguity, including the
  documented GLOBAL coercion.
- A Member still receives `403` for a foreign private Task while an Admin receives `404`.
  Aligning the roles is a separate, explicitly authorized change.
