# Stage B3 Handoff — Assign Everyone Authority and Reviewer Accountability

This record is the canonical description of Stage B3. It builds on `resource/stage-b-handoff.md` (B1) and `resource/stage-b2-handoff.md` (B2) and does not modify them. Read `resource/PRD.md`, `README.md`, and those handoffs first.

Stage B3 is implemented locally and uncommitted. It adds no Prisma schema change and no migration; the migration count stays 22.

## 1. Objective

B1 opened Global read visibility, B2 opened Global claiming. B3 opens **Assign Everyone** to Team Admins without widening Global authority, and makes reviewer accountability explicit for every scope.

```text
SUPER_ADMIN  → GLOBAL or TEAM Everyone
ADMIN        → own TEAM Everyone only, one-time only
MEMBER       → no Everyone creation
```

## 2. Authority

`GET /api/v1/tasks/bulk/recipients` and `POST /api/v1/tasks/bulk` are available to
`SUPER_ADMIN` and `ADMIN`.

| Case                             | Result                                                     |
| -------------------------------- | ---------------------------------------------------------- |
| ADMIN + GLOBAL preview or create | `403 FORBIDDEN`                                            |
| ADMIN + recurrence               | `403 FORBIDDEN` (Team Admin Everyone is one-time only)     |
| ADMIN + own Team                 | allowed                                                    |
| ADMIN + foreign Team             | masked `TEAM_UNAVAILABLE`, identical to a nonexistent Team |
| MEMBER                           | `403` at the route                                         |

A foreign Team reveals no name, recipient identity, count or reviewer. Creation re-reads the
caller and revalidates Team administration inside the serializable transaction; the request
snapshot is never sufficient authority.

## 3. Reviewer policy

One authoritative pure policy (`task-bulk-reviewer.policy.ts`) is used by preview, creation and
recurring occurrence generation.

| Audience / recipient       | Task Team         | Reviewer                                                                                      |
| -------------------------- | ----------------- | --------------------------------------------------------------------------------------------- |
| GLOBAL, Member with a Team | the Member's Team | current ACTIVE Team Admin                                                                     |
| GLOBAL, Teamless Member    | none              | creating ACTIVE Super Admin                                                                   |
| GLOBAL, ADMIN recipient    | none              | creating ACTIVE Super Admin                                                                   |
| TEAM, Member               | the batch Team    | current ACTIVE Team Admin                                                                     |
| TEAM, ADMIN recipient      | none              | creating Super Admin, or an independent ACTIVE Super Admin when the creator is that recipient |
| TEAM, creating Admin       | none              | independent ACTIVE Super Admin                                                                |

Independent Super Admin selection is deterministic: the oldest `ACTIVE` `SUPER_ADMIN` that is not
the creator (`createdAt` ascending, then `id`). No independent reviewer means the whole batch is
rejected before any write. Self-review (`reviewerUserId === responsibleUserId`) is prohibited for
every recipient.

Teamless Members are eligible for GLOBAL (reviewer = creator) and remain impossible for TEAM, so
`NO_TEAM_MEMBERSHIP` is now only a defensive TEAM blocker. SUPER_ADMIN is never a recipient.

Team-bound child Tasks keep the current-Team-Admin review rule, so a Team transfer moves review
authority with the Team. Teamless child Tasks keep the named reviewer.

## 4. Concurrency and transaction model

One serializable transaction per create:

1. Re-read the caller (`ACTIVE` `ADMIN`/`SUPER_ADMIN`). Deactivated creators are refused even with
   a valid session snapshot.
2. Scope/role gate, then the recurrence gate for Team Admins.
3. Resolve the Team through the viewer scope, then `SELECT … FOR UPDATE` the Team row and re-read
   `adminId`. A concurrent transfer either wins (this request is retried and masked) or waits for
   this commit.
4. Resolve recipients and build the reviewer plan from the same snapshot.
5. Assert eligibility and reviewer availability before the first write.
6. Lock the caller and every selected reviewer (`FOR UPDATE`, stable id order) and revalidate
   `ACTIVE` + `ADMIN`/`SUPER_ADMIN`, so a concurrent deactivation cannot slip between validation
   and writing.
7. Create recurrence (Super Admin only), batch, children, assignments, history, Activity and
   notifications. Commit, then send best-effort email.

A raw `FOR UPDATE` that loses a serializable race surfaces as a PostgreSQL `40001` raw-query
failure rather than Prisma `P2034`; `isTransactionConflict` now treats that (and a driver-adapter
`TransactionWriteConflict`) as retryable. Without it the approved lock protocol returned a 500
instead of a masked business error — this was discovered by the B3 concurrency test and fixed.

All-or-nothing: any failure leaves no batch, recurrence, Task, assignment, history, Activity or
notification.

## 5. Preview contract

Additive fields only:

```ts
{
  scope, team, eligibility: {
    status, reason, counts: {
      admins, members, teamlessMembers, eligible, blocked,
    },
    blocked, blockedTruncated,
  },
  reviewers: { id, role, recipientCount }[],
  reviewersTruncated: boolean,
}
```

New reasons: `INDEPENDENT_REVIEWER_UNAVAILABLE` (eligibility) and `NO_INDEPENDENT_REVIEWER`
(per-recipient blocker). Reviewer identifiers are bounded public UUIDs, exposed only for an
audience the caller may inspect. Preview remains advisory; creation revalidates.

## 6. Recurring occurrences

Super Admin recurring Everyone is unchanged in shape and now uses the same reviewer policy per
occurrence, so Teamless Global Members keep the series creator as reviewer. `@@unique(recurrenceId,
occurrenceKey)` still guarantees one materialization. Team Admin recurring Everyone is rejected by
the server and hidden/disabled in the client. The scheduler frequency model and the flexible
1–4-occurrences-per-period feature are untouched.

## 7. Frontend

- `canCreateEveryoneBatch`, `canCreateGlobalEveryoneBatch`, `canCreateTeamEveryoneBatch` mirror
  the backend gates.
- Admin sees Everyone; Member does not. Admin Everyone is TEAM-only (Global remains Super-Admin
  only and is never emitted from an Admin session).
- Recurrence controls are disabled and cleared for Admin Everyone, with an explicit message.
- Eligibility preview shows Teamless count, reviewer count and reviewer-backed Task count.
- Direct Assign / Open Claim (B2) are unchanged.
- Preview keeps its stale-response guard, abort handling, retry and loading states.

## 8. Verification

| Gate                | Result                |
| ------------------- | --------------------- |
| Backend unit        | 98 suites / 935 tests |
| Backend integration | 32 suites / 211 tests |
| Frontend            | 124 files / 743 tests |
| Prisma migrations   | 22 (unchanged)        |

Also passing: backend `lint`, `tsc --noEmit`, `prisma validate`, `build`, `git diff --check`;
frontend `lint`, `typecheck`, full `test`.

B3a added the missing B2 COMPLETED coverage: a responsible Admin on a COMPLETED GLOBAL DIRECT Task
is refused upload and delete with `409 TASK_ATTACHMENTS_NOT_EDITABLE`, and the TaskAttachment,
FileAsset and stored content are preserved.

## 9. Deliberately unchanged

- Prisma schema, migrations, dependencies.
- B1 Global discovery / redaction, B2 claiming, Direct Assign / Open Claim.
- Bulk response shape `{ batchId, recipients, createdTasks }` and all-or-nothing semantics.
- Scheduler frequency model, occurrence uniqueness, email sequence.
- Submission/review authorization semantics; Stage A risk sign-offs.
- `resource/stage-b-handoff.md` and `resource/stage-b2-handoff.md`.

## 10. Known limitations

- A named Teamless reviewer (Super Admin) who is later deactivated makes those Tasks unreviewable.
  Approved as a documented residual risk; no automatic reviewer reassignment in B3.
- Team Admin recurring Everyone remains unavailable; it requires a separately approved scheduler
  authority model that follows current Team administration across occurrences.
- The Admin Global Direct Assign picker remains the separately approved B2 enhancement.
