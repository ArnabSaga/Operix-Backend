# Operix Team and Global Task API

This document records the coordinated Task API contract for Team classification, Global classification, in app distribution, attachment access, and opt in Member self claim.

## Create a Task

```http
POST /api/v1/tasks
```

TEAM is the default scope and requires `teamId`. Admin creation remains limited to a Team currently administered by that Admin.

```json
{
  "title": "Prepare monthly operations report",
  "scope": "TEAM",
  "teamId": "<team-public-uuid>"
}
```

Only a Super Admin may create a GLOBAL Task. GLOBAL has no Team and always uses DIRECT completion. A one time GLOBAL Task may be unassigned.

```json
{
  "title": "Organization policy acknowledgement",
  "scope": "GLOBAL",
  "distribution": {
    "notifyAll": true
  }
}
```

For a scheduled one time broadcast, supply only `scheduledAt`.

```json
{
  "title": "Planned maintenance notice",
  "scope": "GLOBAL",
  "distribution": {
    "notifyAll": true,
    "scheduledAt": "2026-09-15T09:00:00+06:00"
  }
}
```

A recurring GLOBAL Task requires `dueAt`, `responsibleUserId`, and a distribution `leadMinutes` value from 0 through 10080. `scheduledAt` is not accepted for recurring distribution.

```json
{
  "title": "Publish organization status",
  "scope": "GLOBAL",
  "dueAt": "2026-09-25T17:00:00+06:00",
  "responsibleUserId": "<user-public-uuid>",
  "recurrence": {
    "frequency": "MONTHLY"
  },
  "distribution": {
    "notifyAll": true,
    "leadMinutes": 1440
  }
}
```

## Task Execution Authority

Only the current Responsible User may start a Task.

A DIRECT Task in `IN_PROGRESS` with a current active assignment may be completed by:

```text
Current Responsible User
Super Admin administrative override
Current Team Admin administrative override for TEAM Tasks
```

Team Admin override does not apply to GLOBAL Tasks. Administrative completion records the actual actor in history and Activity, but it does not transfer or modify Task responsibility.

## Recurring Task Contract

Recurring Tasks use the first `dueAt` value as their calendar anchor. The submitted Task is the first occurrence; the frontend never creates later occurrences.

For a TEAM Task that repeats monthly on the fifth at 9:00 AM in the Operix business timezone:

```json
{
  "title": "Submit Bank Balance",
  "scope": "TEAM",
  "teamId": "<team-public-uuid>",
  "responsibleUserId": "<user-public-uuid>",
  "dueAt": "2026-10-05T09:00:00+06:00",
  "recurrence": {
    "frequency": "MONTHLY",
    "reminderLeadMinutes": 1440
  }
}
```

The server owns the resulting schedule:

```text
Initial occurrence  → 5 Oct 2026, 09:00
Next occurrence     → 5 Nov 2026, 09:00
Following occurrence → 5 Dec 2026, 09:00
```

For a GLOBAL recurrence with both Responsible User reminder and organization broadcast timing:

```json
{
  "title": "Monthly Financial Submission",
  "scope": "GLOBAL",
  "responsibleUserId": "<user-public-uuid>",
  "dueAt": "2026-10-05T09:00:00+06:00",
  "recurrence": {
    "frequency": "MONTHLY",
    "reminderLeadMinutes": 1440
  },
  "distribution": {
    "notifyAll": true,
    "leadMinutes": 720
  }
}
```

```text
Responsible reminder   → 4 Oct 2026, 09:00
Organization broadcast → 4 Oct 2026, 21:00
Task due               → 5 Oct 2026, 09:00
```

Canonical Task responses embed this recurrence summary:

```ts
recurrence: {
  id: string;
  frequency: "WEEKLY" | "MONTHLY";
  nextOccurrenceAt: string;
  reminderLeadMinutes: number;
  distributionLeadMinutes: number | null;
  isActive: boolean;
} | null;
```

`nextOccurrenceAt` is the next scheduled Task occurrence that has not yet been materialized. It is not a reminder, broadcast, or cron timestamp.

`distributionLeadMinutes` has these exact meanings:

```text
null      → recurring organization broadcast disabled
0         → broadcast at the occurrence due time
1..10080  → broadcast that many minutes before the occurrence is due
```

The dedicated recurrence resource uses the same six common fields as the embedded summary:

```http
GET /api/v1/task-recurrences/:recurrenceId
GET /api/v1/task-recurrences/:recurrenceId/occurrences
PATCH /api/v1/task-recurrences/:recurrenceId
```

PATCH changes future series defaults only. Existing Tasks, reminders, and distributions remain unchanged. Setting `distributionLeadMinutes` to `null` disables broadcasts on future occurrences. Pausing stops future generation; resuming selects the next future anchor without backfilling intentionally paused periods. Older overdue occurrences do not block later cycles.

The backend remains authoritative for `nextOccurrenceAt`, occurrence keys, month-end clamping, pause/resume behavior, and Task generation. Clients may display a preview but must not create future Tasks or expose cron-expression terminology.

## Read and Filter

Task responses include `scope`, nullable `team`, and nullable `distribution`.

```ts
{
  scope: "TEAM" | "GLOBAL";
  team: { id: string; name: string } | null;
  distribution: {
    status: "PENDING" | "SENT" | "CANCELLED";
    scheduledAt: string;
    sentAt: string | null;
  } | null;
}
```

Use `GET /api/v1/tasks?scope=GLOBAL` or `GET /api/v1/tasks?scope=TEAM`. `scope=GLOBAL` with `teamId` returns `400 VALIDATION_ERROR`. A `teamId` without scope is treated as TEAM filtering.

### Read visibility (Stage B1)

Every active authenticated user — including a Teamless Member — may read
organization-visible GLOBAL Tasks through the public Task read endpoints:

```http
GET /api/v1/tasks
GET /api/v1/tasks?scope=GLOBAL
GET /api/v1/tasks/:taskId
GET /api/v1/tasks/:taskId/history
```

This widening applies to GLOBAL Tasks only. TEAM and INDIVIDUAL Tasks keep their
existing narrow scope, and a foreign Task still returns `404 TASK_NOT_FOUND`.

Read visibility never grants mutation authority. Editing, assignment, self-claim
configuration, review, completion, attachments, exports, Ask Operix, Dashboard,
Activity, Performance and Inventory keep their existing authorization and still
return the same `403`/`404` responses they returned before B1.

`GET /api/v1/tasks?claimable=true` is a read-only discovery filter. It narrows
to Tasks the claim mutation would currently accept — `PENDING`, `allowSelfClaim`,
non recurring, and no active assignment — and always implies `PENDING` even if
another status was requested. On the public Task endpoints the same query also
selects the **Open Claim discovery pool**, which is described below.

**Discoverability is decided at creation, not by distribution.** A GLOBAL Task
becomes readable and claimable immediately when it is created. Scheduling a
distribution only delays the notification fan out; it never hides the Task and
never blocks a claim.

### TEAM Open Claim discovery

Stage B-R1 completes TEAM Open Claim. The pool is resolved server-side by a
dedicated read predicate (`buildTaskDiscoveryScopeWhere` plus
`TASK_CLAIM_POOL_WHERE`); it never widens `buildTaskScopeWhere`, the mutation
policies or any other read surface.

| Viewer        | Discovery pool                                                                                                  |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `MEMBER`      | organization-wide GLOBAL Open Claim Tasks **plus** Open Claim Tasks of the Team the Member currently belongs to |
| Teamless      | GLOBAL only                                                                                                     |
| `ADMIN`       | GLOBAL only — discovery never becomes a TEAM self-claim path for Admins                                         |
| `SUPER_ADMIN` | unchanged (already reads everything; no self-claim path in V1)                                                  |

"Open Claim" means the exact mutation preconditions: `scope` is `GLOBAL` or
`TEAM`, `status = PENDING`, `allowSelfClaim = true`, `recurrenceId = null`, and no
active `TaskAssignment`. An assigned, started, completed, cancelled, disabled or
recurring Task is never in the pool.

Team membership is resolved from `TeamMember` on every request, so a stale client
Team identifier or a removed membership cannot keep discovery access.

`GET /api/v1/tasks?claimable=true` returns the combined pool with
server-authoritative pagination and `meta.total`; clients must not pin
`scope=GLOBAL` when they mean the full pool.

`GET /api/v1/tasks/:taskId` accepts the same pool as a **discovery-only** read:
a Member may open a claimable Task of their own Team to decide whether to claim
it. That response is reduced — `completionNote`, `reminder`,
`owner.employeeId`, `responsible.employeeId` and `reviewer.employeeId` are
`null` — and it grants no authority. The decision facts stay visible:
`description`, `remarks`, `priority`, `dueAt`, scope, Team, owner/reviewer name
and `designation`, plus `distribution`. A claimable Task is non-recurring by
definition, so `recurrence` is always `null` in this pool.

Submissions, attachments, Task history, review, editing, assignment, export and
Ask Operix remain out of scope, and the access ends as soon as the Task leaves
the pool. The list applies the same reduction to TEAM rows returned through
discovery.

### Organization-only Global redaction

A viewer who reaches a GLOBAL Task solely through the organization-wide read
permission receives a value-redacted response with the same shape. The following
fields are `null`:

- `completionNote`
- `reminder`
- `owner.employeeId`
- `responsible.employeeId`

The global `distribution` object is visible because it is organization-wide
information by nature. `description`, `remarks`, `designation`,
`scheduledStartAt`, lifecycle timestamps, the embedded `recurrence` summary and
status history remain visible. Full recurrence-series endpoints stay restricted.

Full detail is preserved for the Super Admin, the Task owner, the current
Responsible User, and a current Team Admin. TEAM and INDIVIDUAL responses are
never redacted.

List and detail use the same classifier, so the same viewer sees the same field
visibility in both.

## Manage a Pending Distribution

The Task Owner or a Super Admin may reschedule or cancel a PENDING distribution.

```http
PATCH /api/v1/tasks/:taskId/distribution
Content-Type: application/json

{
  "scheduledAt": "2026-09-15T08:30:00+06:00"
}
```

```http
POST /api/v1/tasks/:taskId/distribution/cancel
```

SENT and CANCELLED distributions are immutable. Cancelling one recurring occurrence does not disable distribution on future occurrences.

## Attachment Contract

Task attachment upload requires a Super Admin, the Owner Admin, the current Responsible Member, or — for GLOBAL Tasks only — the current Responsible Admin. Task attachment deletion requires the same authority, but a Responsible Member or Responsible Admin may delete only an attachment they personally uploaded. Mutation is allowed only while PENDING or ASSIGNED and not started. A SENT GLOBAL distribution locks Owner Admin and Super Admin mutation, but the current Responsible Member or Responsible Admin may still upload and delete only their own uploads until execution starts. This exception is GLOBAL only and does not apply to TEAM Tasks.

A Responsible Admin on a GLOBAL Task keeps exactly the Member rules: same lifecycle window, same uploader scoped deletion, same post distribution exception. It never grants `OWNER_ADMIN` authority, so a claiming Admin still cannot delete other uploaders' attachments, edit the definition, reassign, toggle self claim, or manage distribution.

GLOBAL Task attachments are readable by every active authenticated role. TEAM Task and submission attachment authorization remain unchanged.

Frontend attachment controls should use the same authority and editability split:

```ts
const responsibleUser =
  (viewer.role === 'MEMBER' ||
    (viewer.role === 'ADMIN' &&
      (task.scope === 'INDIVIDUAL' || task.scope === 'GLOBAL'))) &&
  viewer.id === task.responsible?.id;

const hasAttachmentUploadAuthority =
  viewer.role === 'SUPER_ADMIN' ||
  (viewer.role === 'ADMIN' && viewer.id === task.owner.id) ||
  responsibleUser;

const hasAttachmentDeleteAuthority =
  viewer.role === 'SUPER_ADMIN' ||
  (viewer.role === 'ADMIN' && viewer.id === task.owner.id) ||
  (responsibleUser && viewer.id === attachment.uploadedBy.id);

const lifecycleEditable =
  task.status === 'PENDING' ||
  (task.status === 'ASSIGNED' && task.startedAt === null) ||
  task.status === 'IN_PROGRESS';

const sentGlobalDistribution =
  task.scope === 'GLOBAL' && task.distribution?.status === 'SENT';

const distributionAllowsUpload = !sentGlobalDistribution || responsibleUser;

const distributionAllowsDelete =
  !sentGlobalDistribution ||
  (responsibleUser && viewer.id === attachment.uploadedBy.id);

const canUploadTaskAttachments =
  hasAttachmentUploadAuthority && lifecycleEditable && distributionAllowsUpload;

const canDeleteTaskAttachment =
  hasAttachmentDeleteAuthority && lifecycleEditable && distributionAllowsDelete;
```

Responsible User mutation is limited to the current Responsible User during the pre execution edit window. Responsible Members and Responsible Admins may delete only attachments they uploaded. Owner Admins and Super Admins may delete any TaskAttachment on an eligible Task, except after a GLOBAL distribution has been sent. DIRECT completion evidence remains a separate future artifact concept.

Attachment responses expose:

```ts
uploadedBy: {
  id: string;
  name: string;
}
```

The uploader ID is a public User UUID. Private User IDs and Cloudinary storage identifiers are never returned.

The upload validator canonicalizes `image/jpg` to `image/jpeg` and still requires JPEG binary content. DOCX, XLSX, and PPTX files declared as `application/zip` or `application/octet-stream` are accepted only when binary package inspection identifies the matching OOXML subtype and the filename extension agrees. Generic ZIP files and renamed Office packages are rejected.

## Assignment Strategy and Self Claim

### Explicit creation strategy (Stage B2)

`POST /api/v1/tasks` accepts an optional `assignmentStrategy`:

```ts
assignmentStrategy?: 'DIRECT_ASSIGN' | 'OPEN_CLAIM';
```

It is a TypeScript only field. Nothing is persisted beyond the existing `status` and `allowSelfClaim` pair, so no schema change or migration is involved. When supplied it is validated before any database write:

```text
DIRECT_ASSIGN
→ responsibleUserId required
→ allowSelfClaim must be absent or false
→ valid for TEAM, GLOBAL, and recurrence

OPEN_CLAIM
→ responsibleUserId forbidden
→ recurrence forbidden
→ allowSelfClaim must be absent or true
→ valid for TEAM and GLOBAL
```

The bulk "Assign Everyone" endpoints do not accept this field and are unchanged.

### Legacy inference when the field is omitted

Every existing create request stays valid. With no `assignmentStrategy`, the pre B2 derivation runs unchanged, including the documented compatibility coercion:

```text
GLOBAL one time with allowSelfClaim:false and no Responsible
→ persisted as Open Claim (allowSelfClaim = true)
```

This coercion is a compatibility rule, not a recommendation. A client that wants "not claimable" must send `DIRECT_ASSIGN` with a Responsible user.

### Canonical creation derivation

Task creation accepts `allowSelfClaim`, but GLOBAL Tasks derive the canonical value from the resolved Task configuration instead of trusting the client flag:

```text
GLOBAL one time without Responsible
→ allowSelfClaim = true

GLOBAL one time with Responsible
→ allowSelfClaim = false

GLOBAL recurring
→ Responsible required
→ allowSelfClaim = false
```

TEAM one time unassigned Tasks keep the existing optional self claim behavior. TEAM assigned or recurring Tasks keep self claim disabled, and stale `allowSelfClaim=true` input remains invalid for those combinations.

The Task Owner or a Super Admin may enable or disable self claim while an eligible TEAM Task is PENDING, unassigned, and non recurring. A Super Admin may also repair an eligible legacy GLOBAL Task by enabling self claim, but a GLOBAL one time PENDING unassigned Task cannot be disabled back into an unclaimable state:

```http
PATCH /api/v1/tasks/:taskId/self-claim
Content-Type: application/json

{
  "enabled": true
}
```

### Claim authority and privacy (Stage B2)

An active Member may claim any Task reachable through the Stage A rules. A TEAM Task is claimable only while the Member currently belongs to that Task's Team.

An active Admin may claim **GLOBAL Tasks only**. Admin claim never becomes administrative Task authority: the claiming Admin gains no definition edit, reassignment, self claim configuration, distribution management, reviewer authority, or `OWNER_ADMIN` attachment authority.

```http
POST /api/v1/tasks/:taskId/claim
```

| Viewer / Task | Nonexistent          | GLOBAL eligible | GLOBAL disabled, recurring, assigned or not PENDING | TEAM or INDIVIDUAL readable                                         | TEAM or INDIVIDUAL unreadable |
| ------------- | -------------------- | --------------- | --------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------- |
| `ADMIN`       | `404 TASK_NOT_FOUND` | `201`           | `409` (existing code)                               | `403 FORBIDDEN`                                                     | `404 TASK_NOT_FOUND`          |
| `MEMBER`      | `404`                | `201`           | `409`                                               | `201` when in the Task Team and flags allow, else `403` (unchanged) | `403` (unchanged)             |
| `SUPER_ADMIN` | `403` at the guard   | `403`           | `403`                                               | `403`                                                               | `403`                         |

For an Admin, an inaccessible private Task and a nonexistent Task both return the same `404 TASK_NOT_FOUND`, evaluated with the same read predicate as `GET /api/v1/tasks/:taskId`, so no foreign Task existence is disclosed. A readable but ineligible TEAM or INDIVIDUAL Task returns `403 FORBIDDEN`. MEMBER claim responses are unchanged.

The claim re-reads the claimant's role, ACTIVE status and Team membership inside the serializable transaction, so a stale session after a demotion, deactivation or Team removal cannot claim.

The claim creates the normal responsibility and status history, returns the canonical Task with the claimant as `responsible`, and sends the assignment email after commit. Exactly one concurrent claimant succeeds. Other concurrent claim attempts receive `409 TASK_CLAIM_CONFLICT` without winner information. The partial unique active assignment index, the PENDING status transition guard and the existing conflict mapping are unchanged.

Self claim notifies the claimant and Task Owner only, using role-neutral wording. It never triggers GLOBAL distribution fan out.

Task responses expose:

```ts
allowSelfClaim: boolean;
```

The client derives claimability from:

```ts
(viewer.role === 'MEMBER' ||
  (viewer.role === 'ADMIN' && task.scope === 'GLOBAL')) &&
  task.allowSelfClaim === true &&
  task.status === 'PENDING' &&
  task.responsible === null &&
  task.recurrence === null;
```

The backend always revalidates these conditions.

## Voluntary Task release (Stage B4)

```http
POST /api/v1/tasks/:taskId/release
```

Release is **not** administrative reassignment. It lets the person who personally claimed a Task hand it back to the pool it came from. For a GLOBAL Task that pool is organization-wide and discoverable by every active user. For a TEAM Task the pool is the Task's current Team: only Members of that Team can discover and re-claim it, and a Teamless or foreign Member never sees it. Every authenticated Task role may call the route; the transaction's ownership rule is the real authority.

### Eligibility

| Rule                                  | Value                                                                 |
| ------------------------------------- | --------------------------------------------------------------------- |
| Actor                                 | `ACTIVE`, re-read inside the transaction                              |
| Actor is the current responsible user | `TaskAssignment.unassignedAt IS NULL` and `responsibleUserId = actor` |
| Status                                | `ASSIGNED`                                                            |
| `startedAt`                           | `null`                                                                |
| `recurrenceId`                        | `null`                                                                |
| `scope`                               | `GLOBAL` or `TEAM` (`INDIVIDUAL` is an Assign Everyone child)         |
| `allowSelfClaim`                      | `true` — the claim-provenance invariant                               |

`allowSelfClaim` is the provenance proof: `assignTask`, Assign Everyone creation and every creation path that sets a responsible user force it to `false`, and `claimTask` never changes it. An active assignment on a Task whose `allowSelfClaim` is still `true` can therefore only have come from a claim.

Administratively assigned work, started work, terminal work, recurring occurrences, `INDIVIDUAL` children and another user's assignment can never be released.

### Response and errors

| Condition                                 | Result                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| First successful release                  | `200` with the updated Task (`status = PENDING`, `responsible = null`) |
| Repeating a GLOBAL release                | `403 TASK_NOT_RESPONSIBLE` — the Task stays organization-readable      |
| Repeating a TEAM release                  | `404 TASK_NOT_FOUND` — the former Member lost narrow read access       |
| Readable Task held by someone else        | `403 TASK_NOT_RESPONSIBLE`                                             |
| Foreign or nonexistent Task               | `404 TASK_NOT_FOUND` (masked)                                          |
| Non-releasable state                      | `409 TASK_RELEASE_NOT_ALLOWED` with `details.reason`                   |
| Concurrent release, start or reassignment | `409 TASK_RELEASE_CONFLICT` or an existing status conflict             |

There is no idempotent replay. A second call never creates a second release event: the responsibility check fails first, so no history, Activity or notification row is duplicated. The first response is built from inside the transaction, never from a post-commit narrow read.

### Transaction

One serializable transaction: re-read the actor, resolve the Task through the same organization read scope as the detail endpoint, require exactly one active assignment owned by the actor, evaluate the policy, conditionally close the assignment (`unassignedAt: null` guard), conditionally move `ASSIGNED → PENDING`, append the fixed system history note `Task released.`, write `TASK_RELEASED` Activity, and notify the Task owner when the releaser is not the owner. No release email is sent.

`@unique(recurrenceId, occurrenceKey)` and the partial unique active assignment index are untouched. `TaskStatusHistory.notes` stays system-generated, so no user-supplied text can enter organization-visible history.

`TASK_RELEASED` Activity metadata is intentionally empty: the releaser already lives on `ActivityLog.actor`, and no internal database identifier is serialized.

## Assign Everyone batches

### Authority (Stage B3)

```http
GET  /api/v1/tasks/bulk/recipients?scope=TEAM|GLOBAL[&teamId=<public-uuid>]
POST /api/v1/tasks/bulk
```

`SUPER_ADMIN` may target `GLOBAL` or any `TEAM`. An `ADMIN` may target only a `TEAM` they currently administer. `MEMBER` is refused at the route.

- `ADMIN` + `GLOBAL` → `403 FORBIDDEN` for preview and creation.
- `ADMIN` + `recurrence` → `403 FORBIDDEN`; Team Admin Everyone is one-time only in B3.
- A foreign or nonexistent Team produces the same masked `TEAM_UNAVAILABLE` outcome for preview and creation. No Team name, recipient identity or count is disclosed.
- Creation re-reads the caller and revalidates Team administration inside the serializable transaction. The Team row is locked (`SELECT … FOR UPDATE`) so a concurrent Team administration transfer and this creation are strictly ordered: whichever commits first wins, the other observes the committed result.
- The caller and every selected reviewer are locked and revalidated as ACTIVE ADMIN/SUPER_ADMIN before the first Task is written.

### Recipients and reviewers

Each recipient receives an independent `INDIVIDUAL`, `ASSIGNED`, `REVIEW_REQUIRED` Task with one active assignment, two status-history rows, Activity and a notification. Creation is all-or-nothing.

| Audience / recipient                 | Task Team         | Reviewer                                                                                        |
| ------------------------------------ | ----------------- | ----------------------------------------------------------------------------------------------- |
| `GLOBAL`, Member with a current Team | the Member's Team | current ACTIVE Team Admin                                                                       |
| `GLOBAL`, Teamless Member            | none              | creating ACTIVE Super Admin                                                                     |
| `GLOBAL`, ADMIN recipient            | none              | creating ACTIVE Super Admin                                                                     |
| `TEAM`, Member                       | the batch Team    | current ACTIVE Team Admin                                                                       |
| `TEAM`, ADMIN recipient              | none              | creating Super Admin, or, when the creator is that recipient, an independent ACTIVE Super Admin |
| `TEAM`, the creating Admin           | none              | independent ACTIVE Super Admin                                                                  |

An independent Super Admin is selected deterministically: the oldest ACTIVE Super Admin that is not the creator (`createdAt` ascending, then `id`). If none exists, the whole batch is rejected before any Task, batch, recurrence, assignment, history, Activity or notification row is written. Self-review (`reviewerUserId === responsibleUserId`) is prohibited for every recipient.

Teamless Members are no longer blocked for `GLOBAL` (that is the B3 change); they remain impossible in a `TEAM` audience. SUPER_ADMIN is never a recipient.

The stored reviewer is attribution for Teamless Tasks only. A Team-bound Task remains reviewable by the **current** Team Admin, so a transfer moves review authority with the Team.

### Preview contract

The preview is advisory; creation revalidates everything. Existing fields are preserved and extended additively:

```ts
{
  scope: "TEAM" | "GLOBAL";
  team: { id: string; name: string } | null;
  eligibility: {
    status: "ELIGIBLE" | "BLOCKED";
    reason:
      | "NO_ACTIVE_RECIPIENTS"
      | "MEMBER_WITHOUT_ACTIVE_REVIEWER"
      | "INDEPENDENT_REVIEWER_UNAVAILABLE"
      | "TEAM_WITHOUT_ACTIVE_ADMIN"
      | "TEAM_UNAVAILABLE"
      | null;
    counts: {
      admins: number;
      members: number;
      teamlessMembers: number;
      eligible: number;
      blocked: number;
    };
    blocked: { id: string; reason: string; teamId: string | null }[];
    blockedTruncated: boolean;
  };
  reviewers: { id: string; role: "ADMIN" | "SUPER_ADMIN"; recipientCount: number }[];
  reviewersTruncated: boolean;
}
```

`reviewers` contains bounded public User UUIDs only, and only for an audience the caller may inspect. A masked foreign/nonexistent Team returns `team: null`, `TEAM_UNAVAILABLE`, zero counts and no reviewers.

### Recurring occurrences

`SUPER_ADMIN` recurring Everyone remains supported. Every occurrence re-resolves recipients and rebuilds the same reviewer plan, so Teamless Global Members keep the series creator as their reviewer. The occurrence is materialized at most once via `@@unique(recurrenceId, occurrenceKey)`; a generation-time eligibility or reviewer failure blocks that occurrence and records the existing reason.

Team Admin recurring Everyone is not available in B3; the server rejects the request and the client must not emit it.

## Frontend Error Guide

| Result                              | Meaning                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| `403` upload                        | Viewer is not a Super Admin, Owner Admin, or current Responsible Member                 |
| `403` delete                        | Viewer lacks Task authority, or a Responsible Member is deleting somebody else's upload |
| `409 TASK_ATTACHMENTS_NOT_EDITABLE` | Task execution or a sent broadcast locked attachments                                   |
| `503 FILE_STORAGE_UNAVAILABLE`      | Backend storage is disabled or unavailable                                              |
| `400 FILE_TYPE_NOT_ALLOWED`         | MIME, filename extension, or binary validation failed                                   |
| `413 FILE_TOO_LARGE`                | File exceeds the configured maximum                                                     |
| `409 TASK_CLAIM_CONFLICT`           | Another Member claimed the Task first                                                   |

Frontend Task contracts must replace `teamId`, `createdById`, `assignedMemberId`, Task assignment `memberId`, and `uploadedById` with `scope` plus `team`, `owner`, `responsible`, `responsibleUserId`, and `uploadedBy`. General assignment requests send `responsibleUserId`.

## Recurrence Frontend Handoff

Use product language in Task creation and detail views:

```text
Repeat
Does not repeat
Weekly
Monthly
First due date
Reminder before due
Broadcast before due
Next scheduled Task occurrence
```

When recurrence is enabled, require a future first due date and a Responsible User, use DIRECT completion, and hide or disable Member self claim. GLOBAL recurrence may optionally configure an organization broadcast lead separately from the Responsible User reminder lead.

Recurring reminder configuration is nested under `recurrence`:

```ts
recurrence: {
  frequency,
  reminderLeadMinutes,
}
```

Do not send a root-level `reminderLeadMinutes` field.

The frontend may preview text such as `Repeats monthly on the 5th at 9:00 AM`, but it must never generate or persist later occurrences. It reads `nextOccurrenceAt` from the backend, uses the recurrence APIs for pause, resume, future-series edits, and occurrence history, and treats each occurrence as a normal Task. Do not expose cron, cron expressions, RRULE, or scheduler rule terminology.

## Coordinated Release

The recurrence summary addition is backward compatible, so the backend may deploy before a frontend that starts using `distributionLeadMinutes`. The wider Task contract still uses nullable `team`, `scope`, `distribution`, `allowSelfClaim`, `responsibleUserId`, and `uploadedBy` as documented above.
