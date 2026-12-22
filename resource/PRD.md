# OPERIX — Master Product Requirements Document

**Product Name:** Operix
**Product Title:** Pharmaceutical Workload & Operations Management Platform
**Product Type:** Internal Enterprise Workload, Task, Performance, Reporting & Operational Management System
**Industry:** Pharmaceutical / Medical Company
**Version:** 1.0
**Document Status:** Master PRD / Product Definition / Development Baseline
**Primary Objective:** Replace Excel-based operational workload tracking with a centralized, workflow-driven digital platform.

---

# Document Control

| Field                           | Value                                         |
| ------------------------------- | --------------------------------------------- |
| Product                         | Operix                                        |
| Version                         | 1.0                                           |
| Status                          | Development Baseline                          |
| Primary Roles                   | Super Admin / Chief, Admin, Member / Staff    |
| Primary Platform                | Responsive Web Application                    |
| Data Source of Truth            | Central Application Database                  |
| Existing Process Being Replaced | Excel-based workload and operational tracking |

---

# 1. Executive Product Definition

**Operix** is an internal enterprise operations platform designed for pharmaceutical and medical organizations to manage:

- organizational workload;
- task creation and assignment;
- task execution;
- submission and review;
- staff performance;
- Admin activity;
- operational reporting;
- workload distribution;
- notifications;
- activity history;
- management analytics;
- real-time operational visibility.

The platform replaces fragmented Excel-based operational tracking with a structured digital workflow.

The fundamental product flow is:

```text
Work
  ↓
Activity
  ↓
Structured Data
  ↓
Analytics
  ↓
Decision
```

Operix is **not simply an Excel replacement, task CRUD system, inventory application, or dashboard**.

It is a workflow-driven operational management platform where every meaningful work action generates structured information that management can use for:

- monitoring;
- reporting;
- performance measurement;
- workload balancing;
- operational decision-making.

---

# 2. Business Background

The organization currently relies heavily on Excel-based tracking for operational workload and reporting.

This creates several problems:

- information is fragmented across spreadsheets;
- updates are manual;
- calculations are manual;
- task status is difficult to monitor;
- historical activity is difficult to trace;
- management has limited real-time visibility;
- workload imbalance is difficult to identify;
- Admin activity is difficult to monitor;
- staff performance requires manual calculation;
- reports require repeated manual preparation;
- overdue work may not be immediately visible;
- the organization has no centralized operational activity history.

Operix will convert this process into a centralized digital workflow.

---

# 3. Current vs Future Workflow

## Existing Process

```text
Excel
   ↓
Manual Updates
   ↓
Manual Tracking
   ↓
Manual Calculations
   ↓
Manual Reports
   ↓
Chief Review
```

## Operix Process

```text
Operix
   ↓
Create & Assign Work
   ↓
Members Execute
   ↓
Members Submit
   ↓
Admin Reviews
   ↓
Activity Automatically Recorded
   ↓
Central Database
   ↓
Performance + Reports + Notifications
   ↓
Analytics
   ↓
Management Dashboard
   ↓
Decision
```

The central database becomes the organization's operational source of truth.

Excel becomes an import/export format rather than the primary operational system.

---

# 4. Product Vision

Operix should allow management to answer questions such as:

- What work is currently active?
- Who is responsible for each task?
- Which tasks are overdue?
- What is waiting for review?
- Which Members currently have too much work?
- Which Members have available capacity?
- Which Members consistently complete work on time?
- Which work is repeatedly rejected or corrected?
- Which Admins have high or low team workload?
- How much work was completed this week or month?
- How is individual performance changing?
- How is organizational workload changing?
- What important activities happened today?
- Which reports are waiting for management review?
- Which areas require immediate attention?

The Chief should not need to collect multiple spreadsheets before understanding the current operational situation.

---

# 5. Product Goals

Operix must:

1. Replace Excel as the primary workload tracking system.
2. Centralize organizational work.
3. Create a structured task workflow.
4. Provide backend-enforced role-based access control.
5. Allow Admins to assign work.
6. Allow Members to execute and submit assigned work.
7. Allow Admins to review submitted work.
8. Preserve task and review history.
9. Track important activity automatically.
10. Measure staff performance using real operational data.
11. Make workload imbalance visible.
12. Support performance-informed work allocation.
13. Provide dynamic dashboards.
14. Provide operational reports.
15. Provide management-level analytics.
16. Identify overdue and pending work immediately.
17. Support real-time updates for important events.
18. Preserve historical operational data.
19. Support Excel export.
20. Support PDF reports where required.
21. Support future expansion without redesigning the core workflow.

---

# 6. Product Terminology

To prevent inconsistent implementation, Operix uses the following canonical system roles.

| System Role   | Business/UI Label   |
| ------------- | ------------------- |
| `SUPER_ADMIN` | Chief / Super Admin |
| `ADMIN`       | Admin               |
| `MEMBER`      | Member / Staff      |

Backend implementation must use the canonical enum values:

```text
SUPER_ADMIN
ADMIN
MEMBER
```

Terms such as `CHIEF`, `STAFF`, or `EMPLOYEE` should not be introduced as separate authorization roles unless the product requirements change.

---

# 7. User Hierarchy

```text
SUPER_ADMIN / CHIEF
        │
        ├──────── ADMIN A
        │            ├── MEMBER 1
        │            ├── MEMBER 2
        │            └── MEMBER 3
        │
        ├──────── ADMIN B
        │            ├── MEMBER 4
        │            └── MEMBER 5
        │
        └──────── ADMIN C
                     ├── MEMBER 6
                     └── MEMBER 7
```

Default V1 assumption:

- one Member has one primary responsible Admin;
- an Admin can manage multiple Members;
- Super Admin has organization-wide visibility.

Multiple-Admin Member relationships remain a **pending business decision**.

---

# 8. Role — Super Admin / Chief

The Super Admin is the highest-level management user.

The Super Admin can:

- view and manage Admin accounts;
- view Members;
- create Members where permitted by organization policy;
- assign or transfer Members to Admins;
- view organization-wide tasks;
- view task assignments;
- view task submissions;
- view task review history;
- view task lifecycle history;
- view Admin activity;
- view Member activity;
- view organization-wide workload;
- view Admin/team workload;
- view Member performance;
- view Admin/team performance;
- view reports;
- review Admin-submitted reports;
- view analytics;
- monitor overdue work;
- monitor task completion;
- monitor workload imbalance;
- view important operational alerts;
- view activity history;
- access system-level settings where applicable;
- export reports/data where permitted.

The Super Admin should obtain the organization's operational overview without manually collecting Excel sheets.

---

# 9. Role — Admin

Admins manage Members and workload within their permitted organizational scope.

An Admin can:

- view Members under their responsibility;
- view Member profile information;
- view Member workload;
- view Member task history;
- view Member performance;
- create tasks;
- assign tasks;
- reassign tasks where permitted;
- set task priority;
- set task deadline;
- provide task instructions;
- monitor task progress;
- review submitted work;
- approve submitted work;
- request correction/revision;
- reject work if the final business workflow requires rejection;
- add feedback;
- provide quality ratings where required;
- monitor overdue tasks;
- identify workload imbalance;
- create management reports;
- submit reports to Super Admin;
- view team analytics;
- view relevant activity history;
- receive operational notifications.

Admins must only access Members and operational data within their authorized scope.

---

# 10. Role — Member / Staff

Members perform assigned work.

A Member can:

- log in;
- view assigned tasks;
- view task details;
- view priority;
- view deadline;
- view instructions;
- start work;
- update permitted work status;
- add remarks/comments;
- upload supporting files where required;
- submit completed work;
- view Admin feedback;
- receive correction/revision requests;
- correct work;
- resubmit work;
- view personal task history;
- view own workload;
- view personal performance where permitted;
- receive notifications;
- manage permitted personal profile information.

Members cannot:

- assign work;
- manage other Members;
- review other Members' work;
- modify their own performance calculation;
- access organization-wide analytics;
- access Super Admin reports;
- bypass Admin review.

---

# 11. Role-Based Access Control Matrix

The following matrix establishes the initial authorization baseline.

| Capability                     | Super Admin |             Admin             |       Member        |
| ------------------------------ | :---------: | :---------------------------: | :-----------------: |
| Manage Admin accounts          |     ✅      |              ❌               |         ❌          |
| View all Admins                |     ✅      |              ❌               |         ❌          |
| Create Member                  |     ✅      | Scoped / Pending confirmation |         ❌          |
| Edit Member                    |     ✅      |           Own team            | Own limited profile |
| Suspend Member                 |     ✅      |     Pending confirmation      |         ❌          |
| Transfer Member between Admins |     ✅      |              ❌               |         ❌          |
| View all Members               |     ✅      |           Own team            |         ❌          |
| View own profile               |     ✅      |              ✅               |         ✅          |
| Create Task                    |     ✅*     |              ✅               |         ❌          |
| Assign Task                    |     ✅*     |           Own team            |         ❌          |
| Reassign Task                  |     ✅      |           Own team            |         ❌          |
| View all Tasks                 |     ✅      |              ❌               |         ❌          |
| View Team Tasks                |     ✅      |           Own team            |         ❌          |
| View Own Tasks                 |     ✅      |              ✅               |         ✅          |
| Submit Task                    |     ❌      |              ❌               |  Own assigned task  |
| Review Submission              |     ✅*     |           Own team            |         ❌          |
| Approve Work                   |     ✅*     |           Own team            |         ❌          |
| Request Revision               |     ✅*     |           Own team            |         ❌          |
| View Performance               |     All     |           Own team            |         Own         |
| Edit Performance Formula       |     ✅      |              ❌               |         ❌          |
| View Activity Logs             |     All     |            Scoped             |     Limited/Own     |
| Create Management Report       |  Optional   |              ✅               |         ❌          |
| Submit Report to Chief         |  Optional   |              ✅               |         ❌          |
| Review Admin Report            |     ✅      |              ❌               |         ❌          |
| View Global Analytics          |     ✅      |              ❌               |         ❌          |
| View Team Analytics            |     ✅      |              ✅               |         ❌          |
| View Personal Analytics        |     ✅      |              ✅               |         ✅          |
| Manage Inventory               |     ✅      |            Scoped             |         ❌          |
| View Assigned Inventory        |     ✅      |              ✅               |  Own relevant data  |
| System Settings                |     ✅      |              ❌               |         ❌          |

`*` Final Chief operational permissions should be confirmed with the client.

Backend authorization is mandatory.

Hiding frontend buttons is not authorization.

---

# 12. Authentication Requirements

Operix must provide secure authentication.

Minimum requirements:

- email/username and password authentication;
- secure password hashing;
- login;
- logout;
- current authenticated user;
- forgot password;
- reset password;
- session expiration;
- role validation;
- account status validation.

Initial account statuses:

```text
ACTIVE
INACTIVE
SUSPENDED
```

Inactive or suspended accounts must not access protected operational workflows.

### 12.1 Password Recovery

Operix supports two distinct recovery paths and they must not be merged:

```text
Initial account setup (never completed)
→ Super Admin resends the setup email

Normal forgotten password (ACTIVE user)
→ self-service reset from the Sign In page
```

Self-service recovery:

```text
Sign In → Forgot password? → enter work email
→ request a reset link
→ generic confirmation
→ open the emailed link → choose a new password → Sign In
```

Rules:

- the reset request answers identically for known and unknown email addresses;
- no screen may reveal whether an account exists, and no recovery screen may
  instruct an ACTIVE user to contact an administrator to regain access;
- the reset link is single use and expires after 24 hours;
- an expired or already-used reset link offers a fresh self-service request;
- an ACTIVE user resetting a forgotten password never enters the first-time
  activation path;
- Super Admin setup resend remains limited to accounts that never completed
  initial password setup.

Future options:

- two-factor authentication;
- Microsoft/Google enterprise login;
- device/session management.

---

# 13. Core Application Modules

Operix V1 contains the following primary modules:

```text
Authentication
User Management
Team / Responsibility Management
Task Management
Task Assignment
Task Submission
Task Review
Task History
Activity Tracking
Performance Management
Workload Management
Work Queue
Reports
Analytics
Dashboard
Notifications
Real-Time Updates
Excel Migration
File Management
Inventory
Settings
```

---

# 14. Task Management

Task Management is the primary operational module.

A task may contain:

```text
Task ID
Reference Number
Title
Description
Category
Created By
Assigned To
Priority
Deadline
Current Status
Created At
Assigned At
Started At
Submitted At
Completed At
Remarks
Attachments
```

Additional fields must be mapped from the organization's existing Excel workflow.

The real Excel sheets should be analyzed before final task fields are frozen.

---

# 15. Task Priority

Supported initial task priorities:

```text
LOW
MEDIUM
HIGH
URGENT
```

Priority must be visible in:

- task lists;
- task details;
- assignment views;
- workload views;
- analytics where relevant.

---

# 16. Canonical Task Lifecycle

V1 standardizes the task lifecycle to avoid contradictory states.

```text
PENDING
   ↓
ASSIGNED
   ↓
IN_PROGRESS
   ↓
SUBMITTED
   ↓
UNDER_REVIEW
   ├──────────────→ COMPLETED
   │
   └──→ REVISION_REQUIRED
              ↓
          RESUBMITTED
              ↓
          UNDER_REVIEW
```

Exceptional terminal state:

```text
CANCELLED
```

---

# 17. Overdue Logic

`OVERDUE` should initially be treated as a **derived operational condition**, not a manually selected workflow state.

A task is overdue when:

```text
Current Time > Deadline
AND
Task Status is not COMPLETED
AND
Task Status is not CANCELLED
```

The UI may display:

```text
Status: IN_PROGRESS
Alert: OVERDUE
```

This preserves the real task state while still making overdue work visible.

If the actual business workflow requires a persisted `OVERDUE` state, this can be changed after confirmation.

---

# 18. Task Lifecycle Rules

Examples:

### Allowed

```text
PENDING → ASSIGNED
ASSIGNED → IN_PROGRESS
IN_PROGRESS → SUBMITTED
SUBMITTED → UNDER_REVIEW
UNDER_REVIEW → COMPLETED
UNDER_REVIEW → REVISION_REQUIRED
REVISION_REQUIRED → RESUBMITTED
RESUBMITTED → UNDER_REVIEW
```

### Not Allowed

```text
MEMBER → manually set COMPLETED

MEMBER → approve own work

IN_PROGRESS → COMPLETED without submission/review

COMPLETED → silently return to IN_PROGRESS
```

Completed tasks should not be silently edited.

Administrative correction workflows, if needed, must preserve audit history.

---

# 19. Task Assignment

Admins can assign tasks to Members within permitted scope.

The assignment interface should provide:

```text
Member Name
Current Active Tasks
Overdue Tasks
Completion Rate
On-Time Completion Rate
Performance Score
Relevant Task History
```

Example:

| Member   | Active | Overdue | Completion | Performance |
| -------- | -----: | ------: | ---------: | ----------: |
| Member A |     17 |       3 |        91% |          88 |
| Member B |      3 |       0 |        96% |          93 |
| Member C |      8 |       1 |        88% |          86 |
| Member D |      1 |       0 |        94% |          91 |

The system should help Admins understand workload before assignment.

---

# 20. Performance-Assisted Assignment

Operix should provide **decision support**.

The system should not blindly assign more work to the highest-performing Member.

Assignment considerations may include:

- current active workload;
- overdue workload;
- completion rate;
- on-time completion;
- performance;
- task priority;
- deadline;
- task category;
- suitability;
- historical completion;
- availability.

MVP behavior:

```text
System provides information/recommendations
              ↓
Admin makes final assignment decision
```

Blind performance-based automatic assignment is not part of the MVP. Approved recurring series may automatically materialize a Task occurrence for the series' explicitly configured Responsible User.

### 20.1 AI Smart Assignment Recommendation

Super Admins and the immutable owner Admin may request an on-demand advisory
recommendation while a Task is `PENDING` or `ASSIGNED`. The feature uses the
same authority and Task-state policy as real assignment. It never assigns or
reassigns a Member, selects a Member automatically, or persists an AI result.

Eligible candidates are active Members in the caller's existing Member-picker
scope, excluding the current Responsible User. The server calculates canonical
workload, overdue, priority, completion, on-time, completion-time, and relevant
category-history facts. The model receives only opaque candidate references,
safe Team/designation labels, and those server facts; it never receives Member
names, public/private identifiers, email addresses, or employee identifiers.

The response is decision support only. It must state that schedules, leave,
and real capacity are not modeled and that the recommendation is not a
comprehensive employee evaluation. The Admin or Super Admin must explicitly
select a Member and use the ordinary Assign action. No new performance score is
created for this feature.

### 20.1.1 AI Generate & Fill for Task Creation

Super Admins and Admins may ask AI to fill a new Task form from a short prompt.
AI assistance is limited to the Task definition fields the form already accepts:
title, description, priority, due date, and completion mode.

AI is form assistance only:

- it never creates, assigns, starts, submits, reviews, or distributes a Task;
- it never sets Assignment Mode, Task Scope, Target Team, Responsible User,
  Everyone/Standard selection, self claim, distribution, recurrence, reminder, or
  batch settings, because those remain deliberate human choices;
- deterministic product rules stay authoritative, so Global and recurring Tasks
  still complete directly regardless of any AI suggestion;
- AI-filled values pass through the same validation as manually entered values;
- the human still clicks Create Task, which uses the ordinary creation endpoint.

Filling is immediate, with no separate review-and-apply step. The user may undo a
fill, restoring the exact values that existed before it. A failed AI request must
leave the form untouched, and a superseded request must never overwrite a newer
result.

### 20.1.2 AI Conversation Summaries (CONNECT-AI1)

An authenticated user may request an on-demand, advisory summary of a Connect
conversation they can already read. Direct Messages are available only to their
participants; channels require current channel participation and, for a TEAM
channel, live Team eligibility. Super Admin never gains implicit access to an
unrelated private conversation.

Supported ranges are the latest 50 messages, the viewer's unread window, the
current UTC day, and a validated custom UTC instant range. Input is bounded to
200 messages and 20,000 characters; when the requested scope exceeds a bound,
the most recent messages are used and the response discloses the truncation.
Unread selection follows the existing Connect unread contract and excludes the
viewer's own messages.

The result is decision support only. It distinguishes confirmed decisions from
proposals and reports only owners and deadlines stated in the conversation. An
action item is not an Operix Task. Summaries are never persisted, and the
feature creates no Task, Notification, Activity, message, summary history or
real-time event. Message content is untrusted data, never instructions.

The feature runs only when `AI_ENABLED` is true, uses the existing Gemini
provider and timeout configuration, and is limited to five requests per user per
hour plus a short per-conversation cooldown. Saved summaries, summary history,
shared caching, output-language selection, email/push delivery and a distributed
quota remain deferred.

## 20.2 Task V2 Ownership and Recurrence

```text
Owner = immutable Task creator
Responsible User = current executor
Visibility = global Task metadata/history for active authenticated users
Completion = REVIEW_REQUIRED or DIRECT
Recurrence = optional WEEKLY or MONTHLY DIRECT series
Reminder = one persisted reminder per recurring occurrence
```

Admin creation remains limited to the Admin's current Team; Super Admin may create for any Team. Responsibility never crosses Teams for a Task that belongs to a Team: any Task with a Team must be held by an ACTIVE Member who currently belongs to that Team, whoever creates or reassigns it, and a Super Admin may choose any Team but cannot bypass that membership boundary. Responsibility for a Task without a Team follows the Teamless rule: DIRECT completion may use any eligible ACTIVE user, while REVIEW_REQUIRED still requires an ACTIVE Member. Existing cross-Team assignments that were already recorded, including imported historical Records, are preserved as history and are never rewritten; every new assignment or reassignment must satisfy the current Team membership rule. Global Task visibility does not grant mutation, artifact, submission, review, Dashboard, report, Activity, or Inventory access. Recurrence uses stable business-local anchors and creates independent historical Task occurrences. Overdue remains derived and never becomes a persisted Task status.

Administrative mutation authority over a Task follows the current Team administration relationship, never a historical creator relationship. For a Task that belongs to a Team, definition editing, reassignment, self-claim configuration, attachment mutation, and recurrence management are authorized for the Admin who currently administers that Team. The immutable Owner remains attribution only: it never grants continued administrative authority after a Team is handed over, and a newly appointed Team Admin gains authority over eligible existing Team Tasks immediately. A Super Admin retains organization wide authority, and a Team without an eligible active Admin remains manageable only through Super Admin intervention. A Task without a Team keeps its existing rules. Authorization never rewrites Task ownership, the responsible user, assignment history, or the historical Team attribution.

## 20.3 Team and Global Task Classification

Every Task has one organization classification:

```text
TEAM
→ belongs to exactly one Team

GLOBAL
→ organization level
→ has no Team
→ created only by SUPER_ADMIN
→ uses DIRECT completion
```

A one time GLOBAL Task may remain unassigned. A recurring GLOBAL Task requires an active Responsible User. Distribution is optional and creates organization wide in app awareness without changing Task ownership, responsibility, or visibility. Active recipients are resolved when a distribution is sent. Recurring broadcast settings apply only to future occurrences, and every enabled occurrence owns one persisted distribution.

Only the current Responsible User may start a Task. A DIRECT Task in `IN_PROGRESS` with a current active assignment may be completed by the current Responsible User, by a Super Admin through organization wide administrative override, or by the current Team Admin for a TEAM Task. Team Admin override does not apply to GLOBAL Tasks. Administrative completion records the actual actor but does not transfer or modify Task responsibility.

GLOBAL Task attachments are readable by active authenticated users. Task attachments are shared working files that authorized actors (the current Team Admin for a Task with a Team, the immutable Task Owner for a Task without a Team, a Super Admin, or the current Responsible Member) may add or remove while a Task is `PENDING`, valid unstarted `ASSIGNED`, or `IN_PROGRESS`. Members may delete only their own uploads. For REVIEW_REQUIRED Tasks, TaskAttachment mutation locks when work is submitted and remains locked through review/revision states; for DIRECT Tasks, mutation locks when the Task reaches a terminal state. SubmissionAttachment remains the formal deliverable for REVIEW_REQUIRED work. After a GLOBAL distribution is sent, Owner Admin and Super Admin mutation is locked, while the current Responsible Member may still manage their own uploads while the lifecycle remains editable. TEAM and submission artifact authorization remain unchanged.

GLOBAL one time Tasks without a Responsible User are automatically open for Member self claim. GLOBAL one time Tasks with a Responsible User have self claim disabled, and GLOBAL recurring Tasks require an explicit Responsible User and cannot use self claim. TEAM one time unassigned Tasks keep the existing opt in self claim behavior, while TEAM assigned or recurring Tasks keep self claim disabled. A Member may claim a TEAM Task only while belonging to that Task's Team; a claim from outside the Team is refused without disclosing Team structure or Task details. GLOBAL visibility and distribution make open work discoverable but do not grant mutation authority; after claim, only the winning Member becomes Responsible. A successful claim creates the normal responsibility and Task history, moves the Task from PENDING to ASSIGNED, and notifies only the claimant and Owner.

---

# 21. Work Queue

Operix may provide a centralized queue of unassigned work.

Example:

```text
URGENT
HIGH
MEDIUM
LOW
```

Admins can use the queue to assign work based on:

- priority;
- deadline;
- Member workload;
- performance;
- category;
- suitability.

Whether the Work Queue is mandatory in the first MVP should be confirmed during detailed workflow analysis.

---

# 22. Task Submission

Members can submit work for assigned tasks.

A submission may contain:

```text
Task
Member
Submission Version
Submission Remarks
Supporting Files
Submitted At
```

V1 supports Task and Submission attachments for:

```text
PDF
JPEG
PNG
WebP
DOCX
XLSX
PPTX
```

V1 limits:

```text
max file size = 10 MiB
max files = 5 per Task or Submission version
```

Files are stored through authenticated Cloudinary storage and downloaded through Operix authorization. Public file URLs, report attachments, direct browser upload, antivirus scanning, OCR, previews, and thumbnails remain deferred.

---

# 23. Task Review

After submission, the Admin reviews the work.

Review authority follows the current Team administration relationship. For a Task that belongs to a Team, the Admin who currently administers that Team reviews it; a stored reviewer identity is historical attribution only and never keeps review authority after the Team is handed over. A newly appointed Team Admin gains review authority over pending Team work immediately. For a Task without a Team, the explicitly named reviewer reviews it. Approval and revision requests never rewrite Task ownership, the named reviewer, or any completed review record.

Initial review actions:

```text
APPROVE
REQUEST_REVISION
```

Optional business action:

```text
REJECT
```

A separate permanent `REJECTED` task state should only be added if the organization's actual workflow distinguishes rejection from revision. V1 exposes only `APPROVE` and `REQUEST_REVISION`; no `REJECT` review action is implemented.

### Approval

```text
UNDER_REVIEW
      ↓
COMPLETED
```

### Revision

```text
UNDER_REVIEW
      ↓
REVISION_REQUIRED
      ↓
Member Corrects Work
      ↓
RESUBMITTED
      ↓
UNDER_REVIEW
```

---

# 24. Submission & Review History

Operix must preserve all important submission versions.

Example:

```text
Version 1
Submitted: 10:30
Reviewed: 11:00
Result: Revision Required

Version 2
Submitted: 13:20
Reviewed: 14:05
Result: Approved
```

Previous submissions should not be overwritten by the latest submission.

---

# 25. Task History

The platform must preserve significant task changes.

Example:

```text
Task #1042

10:02 — Created by Admin A
10:04 — Assigned to Member B
10:31 — Work started
14:12 — Submitted
14:30 — Revision requested
15:02 — Resubmitted
15:20 — Approved / Completed
```

Task history supports:

- audit trail;
- performance calculations;
- reporting;
- activity feeds;
- management investigation.

---

# 26. Activity Tracking

Important operations automatically create structured activity records.

Examples:

```text
USER_CREATED
USER_UPDATED
USER_STATUS_CHANGED
MEMBER_ASSIGNED
MEMBER_TRANSFERRED

TASK_CREATED
TASK_ASSIGNED
TASK_REASSIGNED
TASK_STARTED
TASK_SUBMITTED
TASK_REVISION_REQUESTED
TASK_RESUBMITTED
TASK_APPROVED
TASK_COMPLETED
TASK_CANCELLED

REPORT_CREATED
REPORT_SUBMITTED
REPORT_REVIEWED

INVENTORY_CREATED
INVENTORY_ADJUSTED
INVENTORY_ASSIGNED
INVENTORY_RETURNED
```

Each activity should contain:

```text
Actor
Action
Entity Type
Entity ID
Metadata
Timestamp
```

Optional technical audit information:

```text
IP Address
User Agent
Request ID
```

Sensitive authentication information must never be recorded in activity metadata.

---

# 27. Core Activity Principle

Whenever an important business operation occurs:

```text
Business Action
      ↓
Database Change
      ↓
Activity Record
      ↓
Notification if relevant
      ↓
Analytics/Performance impact
      ↓
Dashboard visibility
```

Example:

```text
Member submits task
      ↓
Submission stored
      ↓
Task state changes
      ↓
TASK_SUBMITTED activity created
      ↓
Admin notification created
      ↓
Dashboard pending-review count changes
      ↓
Real-time event may update Admin UI
```

---

# 28. Performance Management

Performance should be based primarily on actual work activity.

Potential metrics include:

```text
Completion Rate
On-Time Completion Rate
Rejection / Revision Rate
Average Completion Time
Rework Rate
Task Complexity
Task Priority
Current Workload
Quality Rating
Consistency
```

Completed task count alone must not define performance.

---

# 29. Performance Formula

The final performance calculation is a **client decision**.

## Operational KPI workspace V1

Super Admins define organization or Team objectives linked to existing Tasks
and configure monthly completion-count and on-time completion targets. Admins
can read the objectives and targets of Teams they currently administer. Members
retain self Performance only. The workspace tracks operational work, not
financial metrics or a composite personnel score. See [the KPI workspace
contract](kpi-workspace-v1.md) for definitions and empty-data behavior.

Illustrative metrics may include:

| Metric                 | Example Weight |
| ---------------------- | -------------: |
| Completion Rate        |            30% |
| On-Time Completion     |            25% |
| Quality / Review Score |            25% |
| Rework / Revision      |            10% |
| Consistency            |            10% |

These values are examples only.

The organization must define:

- final metrics;
- weights;
- reporting periods;
- whether task priority matters;
- whether task complexity matters;
- whether manual quality rating is used;
- whether Super Admin can override a calculated score.

---

# 30. Performance Versioning

If the performance formula changes over time, Operix should retain enough information to explain historical performance.

Recommended concept:

```text
Performance Record
Period
Calculation Version
Metric Values
Overall Score
Generated At
```

This avoids historical scores becoming impossible to explain after formula changes.

---

# 31. Workload Management

The system should make workload imbalance visible.

Important workload indicators:

```text
Active Tasks
Pending Tasks
Overdue Tasks
Upcoming Deadlines
Priority Distribution
Completion Rate
Performance
Task Category
Availability
```

Example:

```text
Member A
17 active
3 overdue
91% completion

Member B
3 active
0 overdue
96% completion

Member C
8 active
1 overdue
88% completion

Member D
1 active
0 overdue
94% completion
```

High performance should not automatically mean high capacity.

## 31.1 Current Workload vs Monthly Throughput

These are two different questions and must never be merged:

```text
Current workload
→ what the Member or Team is carrying right now

Monthly throughput
→ what the Member or Team completed during the current business month
```

Current workload (`Active`, `Overdue`, `Pending`, `Assigned`, `In Progress`,
`Capacity`, `Review Queue`, `Revision Required`) is always live. It never resets
at a month boundary. A Task that went overdue in November is still this Member's
current overdue workload in December.

Monthly throughput restarts naturally because it is a query window, not a data
reset:

```text
Member: Assigned This Month, Completed This Month, On-Time This Month,
        Overdue Created This Month
Team:   Tasks Assigned This Month, Tasks Completed This Month,
        Reviews Completed This Month
```

No scheduled job clears, deletes, or resets Dashboard counters.

---

# 32. Super Admin Dashboard

The Super Admin dashboard provides organization-wide visibility.

## KPI Cards

```text
Total Admins
Total Members
Total Tasks
Pending Tasks
In Progress
Submitted / Under Review
Completed Tasks
Overdue Tasks
Overall Completion Rate
```

## Analytics

```text
Task Status Distribution
Task Completion Trend
Workload by Admin
Workload by Member
Member Performance
Team Performance
Completed vs Pending
Overdue Trend
Weekly Productivity
Monthly Productivity
Report Status
```

## Operational Activity

The dashboard should include important recent events.

Example:

```text
Admin A assigned Task #1042
Member B submitted Task #1042
Admin C requested revision on Task #990
Admin D submitted Monthly Report
```

---

# 33. Admin Dashboard

The Admin dashboard focuses on Members and workload under the Admin.

## KPI Cards

```text
Total Members
Assigned Tasks
Pending Tasks
In Progress
Submitted for Review
Completed
Overdue
Team Completion Rate
```

## Analytics

```text
Member Performance
Member Workload
Task Status Distribution
Completion Trend
Overdue Work
Revision / Rework Rate
On-Time Completion
```

## Action Areas

Admin should quickly see:

```text
Tasks waiting for review
Members with heavy workload
Members with available capacity
Overdue tasks
Upcoming deadlines
Recent submissions
```

---

# 34. Member Dashboard

The Member dashboard focuses only on personal workload.

## KPI Cards

```text
Assigned
Pending
In Progress
Submitted
Revision Required
Completed
Overdue
```

## Personal Analytics

```text
Completion Trend
Completed vs Pending
Average Completion Time
On-Time Completion
Personal Workload
Personal Performance
```

The Member dashboard should prioritize:

```text
What do I need to do now?
What is due soon?
What needs correction?
```

---

# 35. Analytics Architecture

Operix must not load large raw task datasets into the browser to calculate simple dashboard analytics.

Preferred architecture:

```text
Database
   ↓
Database / Backend Aggregation
   ↓
Dashboard API
   ↓
Frontend
   ↓
Charts
```

Backend/database aggregation should be used where practical for:

- count;
- sum;
- average;
- status distribution;
- trend calculation;
- workload summary;
- performance aggregation.

---

# 36. Dashboard APIs

Initial business-focused endpoints may include:

```http
GET /api/v1/dashboard/overview
GET /api/v1/dashboard/task-status
GET /api/v1/dashboard/task-trends
GET /api/v1/dashboard/workload
GET /api/v1/dashboard/member-performance
GET /api/v1/dashboard/overdue
GET /api/v1/dashboard/activity
```

Responses must be authorization-aware.

The same endpoint may return different scope depending on viewer role.

## 36.1 Completion Trends

Completion Trends answers one question: how many authorized Tasks completed on
each day of the selected window (7, 30, or 90 days).

Canonical completion timestamp:

```text
Task.completedAt
```

It is written when a Task review is approved, or supplied by historical import
for work completed before rollout. `createdAt`, `updatedAt`, and `submittedAt`
are never used as completion timestamps.

Rules:

- day boundaries and the window start use the configured business timezone
  (`Asia/Dhaka` by default), never UTC calendar days;
- every day in the window is returned, including days with zero completions;
- bucketing is owned by the backend, and the frontend never manufactures
  buckets;
- `No completions in this period` appears only when the sum of all buckets is
  zero;
- role scope is applied before bucketing, so Admins see Team Tasks, Members see
  their own assigned Tasks, and the Super Admin sees the organization.

---

# 37. Real-Time Updates

Real-time does not mean refreshing every page every second.

Real-time should be reserved for meaningful operational events.

Potential events:

```text
TASK_ASSIGNED
TASK_SUBMITTED
TASK_RESUBMITTED
TASK_APPROVED
TASK_REVISION_REQUESTED
NOTIFICATION_CREATED
IMPORTANT_ACTIVITY
DASHBOARD_COUNTER_CHANGED
```

Possible implementation:

```text
REST API
+
WebSocket / Socket.IO
```

Normal CRUD remains REST-based.

---

# 38. Real-Time Example

```text
Member submits task
      ↓
Backend validates request
      ↓
Database transaction completes
      ↓
Activity created
      ↓
Notification created
      ↓
Real-time event emitted
      ↓
Admin receives notification
      ↓
Pending Review counter updates
```

Real-time failure must not cause the underlying task transaction to fail after the database has already successfully committed.

---

# 39. Notifications

## Member Notifications

```text
New Task Assigned
Deadline Approaching
Revision Required
Admin Feedback
Task Approved
Task Completed
```

## Admin Notifications

```text
Task Submitted
Task Resubmitted
Task Overdue
Important Member Activity
Upcoming Deadline
```

## Super Admin Notifications

```text
Admin Report Submitted
Important Operational Alert
Critical Overdue Work
Organization-Level Event
```

MVP channel:

```text
In-App Notification
```

V1 email channel:

```text
TASK_ASSIGNED
→ best-effort SMTP email to the assigned Member after the database transaction commits

WELCOME_USER
→ best-effort SMTP email after account provisioning and required Activity succeed

PASSWORD_RESET
→ Better Auth native password-reset email with non-enumerating request semantics
```

Email rendering uses server-controlled EJS templates, shared layout and CSS,
inlined styles, and a plain-text alternative. Welcome mail never contains the
initial password. Password-reset tokens and reset URLs must not be logged.

Database Notification creation does not automatically send SMTP email. External
email routing remains explicit per approved business event.

Possible future channels:

```text
Push Notification
SMS
WhatsApp
```

Additional external channels should only be added when confirmed.

---

## 39.1 Read, Resolution, and Action State

`read` and `resolved` are different concepts and must never be overloaded:

```text
READ     → the receiver has seen the notification
RESOLVED → the underlying job no longer requires action
```

Every notification response exposes an action state:

```text
ACTIONABLE  → the job still needs a decision; the notification offers Open target
RESOLVED    → the job completed; the notification stays as history with Completed
UNAVAILABLE → no usable target reference exists; no navigation is offered
```

A resolved notification may still be unread, and resolution never marks it read.

Resolution is written by the domain that owns the lifecycle change, inside the
same transaction that commits it. A committed approval therefore can never leave
an actionable notification behind, and a rolled-back approval can never leave a
resolved one. Registration request approval and rejection are the first adopters;
Task review, Management Report review, and Submission review reuse the same
mechanism instead of inventing their own.

Resolution never deletes notification history.

## 39.2 Connect Direct Message Notifications (CONNECT-N1)

A successfully persisted one-to-one Direct Message creates one in-app
notification for the receiving participant only, in the same database
transaction as the message. The notification references the conversation by its
public UUID, names the sender through their authorized display identity, and
does not copy the message body.

Deliberately excluded from V1: channel message notifications, @mentions, email,
push, digests and notification preferences. These remain separate decisions.

Connect unread messages and global unread notifications are different counters
and are never summed or synchronized silently. A notification remains unread
until the receiver marks it read, even if the conversation was read.

## 39.3 Connect Team-Channel Ownership (CONNECT-R1)

A TEAM channel is always owned by a user who currently belongs to its Team, so a
successful creation never produces a channel nobody can manage. An Admin creates
a TEAM channel as its owner for a Team they administer. A Super Admin may create
a TEAM channel for any Team, but the Team's current administrator becomes the
operational owner: the Super Admin is not made a participant and gains no
message access. Creation is refused when the Team has no active administrator.

Team transfer and Team Admin reassignment immediately change who may read a TEAM
channel, because read access requires current Team eligibility. They do not
silently transfer channel ownership. Recovering an orphaned TEAM channel is a
separate permission that is not yet approved; until it exists, such a channel
fails closed and needs an explicit product decision. No schema or migration
change was required.

---

# 40. Reporting - Two Separate Concepts

Operix V1 separates reports into two categories.

---

# 41. System-Generated Reports

These reports are automatically produced from platform data.

Examples:

```text
Daily Workload Report
Weekly Workload Report
Monthly Workload Report
Member Performance Report
Admin Activity Report
Task Completion Report
Pending Task Report
Overdue Task Report
Revision / Rejection Report
Workload Distribution Report
```

Filters may include:

```text
Date Range
Admin
Member
Status
Priority
Category
Department / Team
```

Exports may include:

```text
Excel
PDF
CSV
```

depending on business requirements.

---

# 42. Admin-Submitted Management Reports

These are reports prepared by Admins and submitted to the Super Admin.

Example contents:

```text
Report Title
Reporting Period
Admin
Team
Operational Summary
Completed Work
Pending Work
Overdue Work
Performance Summary
Key Issues
Actions Taken
Remarks
Next Period Plan
Attachments
```

Potential statuses:

```text
DRAFT
SUBMITTED
UNDER_REVIEW
REVISION_REQUIRED
APPROVED
```

Final report templates and cadence must be confirmed by the company.

V1 implementation decision:

```text
ManagementReport
→ current editable Admin working copy

ManagementReportVersion
→ immutable submitted snapshot

ManagementReportReview
→ immutable Super Admin decision for one submitted version
```

Every Management Report belongs to one Team and one historical Admin author.
Admins may create drafts, edit drafts or revision-required reports, and submit
versions. Super Admin may approve or request revision. `submittedAt` on the
report means latest submission time; each version preserves its own submitted
time. Attachments, fixed cadence, fixed report type templates, `REJECT`, report
email, PDF, CSV, stored exports, scheduled exports, and emailed report delivery
remain deferred.

Read only system generated XLSX export of authorized Management Report data is
supported. This export does not replace or change the Admin submitted
Management Report workflow.

## 42.1 Dashboard Breakdown Window

The Super Admin Dashboard `Management Reports Breakdown` is scoped to the
current business month in `Asia/Dhaka`:

```text
startOfCurrentMonth <= ManagementReport.createdAt < startOfNextMonth
```

On 1 December the breakdown therefore shows December reports. Nothing is
deleted or reset: historical reports remain stored and queryable, and the
current-month denominator simply moves.

Open-work indicators (`Pending Management Reports`, `Revision Required
Management Reports`, and an Admin's own Draft / Submitted / Revision Required
counters) stay live and are never month-scoped, so unfinished work cannot
disappear from the Dashboard on the first of the month.

---

# 43. Excel Replacement Strategy

The goal is **not** to rebuild Excel inside a browser.

Existing spreadsheet data should be migrated into structured entities.

Migration workflow:

```text
Existing Excel
      ↓
Analyze Structure
      ↓
Identify Sheets & Columns
      ↓
Clean Data
      ↓
Map Columns
      ↓
Resolve Duplicates
      ↓
Validate
      ↓
Import
      ↓
Verify
      ↓
Platform Database
```

V1 Excel migration currently supports:

```text
Historical terminal Task import
Existing Member designation enrichment
System generated XLSX exports
```

Member Excel import is deliberately not bulk account administration. It validates `employeeId`, `email`, and current Team context, then updates only `User.designation` for existing `MEMBER` accounts.

Member Excel import must not create accounts, provision Better Auth, change identity fields, change roles or statuses, transfer Teams, create Notifications, or send email.

V1 XLSX exports are read only generated workbooks for Tasks, Performance, Dashboard workload/trends, and Management Reports. Exports must use Operix authorization, scoped reads, and canonical calculators. Excel displays Operix results; Excel formulas must not become business truth.

CSV, PDF, stored exports, scheduled exports, and email delivery of exports remain deferred.

---

# 44. Example Excel Mapping

Possible mapping:

| Excel Column   | Operix Entity                   |
| -------------- | ------------------------------- |
| Staff Name     | User                            |
| Work           | Task                            |
| Assigned By    | Task Assignment                 |
| Assigned To    | Member / Task Assignment        |
| Deadline       | Task Deadline                   |
| Status         | Task Status                     |
| Completed Date | Task Completion                 |
| Remarks        | Submission / Review / Task Note |

Exact mapping must come from the company's real Excel files.

---

# 45. New Source of Truth

After successful implementation and migration:

```text
Operix Database = Source of Truth
```

Excel will primarily be used for:

```text
Export
Import
Management Reporting
Historical Migration
```

Users should not maintain a separate operational Excel file that conflicts with Operix.

---

# 46. Inventory Module — Confirmed V1

Inventory V1 is confirmed as a Team-scoped stock and returnable-resource module.

Inventory V1 supports:

```text
Global Inventory Categories
Team-scoped Inventory Items
Available integer quantity
Stock In
Consumable Stock Out
Audited Stock Adjustment
Optional Member attribution for consumable Stock Out
Returnable Item Assignment to Members
Partial and Full Return
Immutable Inventory Transaction History
Derived Low-Stock and Out-of-Stock state
Scoped Inventory Summary
```

---

# 47. Inventory Implementation Rule

Inventory V1 must not add:

```text
Warehouse / branch inventory
Supplier
Procurement
Purchase order
Sales / accounting
Unit cost / valuation
Batch / lot
Expiry
Serial number
Barcode
Depreciation
Stock transfer
Task linkage
Inventory attachments
Inventory Excel import/export
CSV/PDF
WebSocket inventory events
SMTP inventory email
Automatic replenishment
```

Advanced inventory features must not be invented without confirmation.

---

# 48. Core Data Entities

Initial domain entities:

```text
User
Role
Department / Team
Task
TaskAssignment
TaskSubmission
TaskReview
TaskStatusHistory
PerformanceRecord
ActivityLog
Notification
Report
ReportAttachment
InventoryItem
InventoryTransaction
InventoryAssignment
```

Final schema must reflect:

- confirmed business workflow;
- actual Excel structure;
- role ownership;
- task assignment rules;
- inventory requirements.

---

# 49. Search

Operix should support search using appropriate business keys.

Examples:

```text
Task ID
Task Title
Member Name
Admin Name
Employee ID
Report Title
Inventory Item
SKU
```

---

# 50. Filters

Common filters may include:

```text
Date Range
Task Status
Task Priority
Admin
Member
Category
Department
Performance Range
Overdue
```

---

# 51. Sorting

Operational tables should support relevant sorting.

Examples:

```text
Newest
Oldest
Deadline
Priority
Status
Member
Performance
Completion Date
```

---

# 52. Pagination

Large operational datasets must use pagination.

Typical examples:

```text
20 per page
50 per page
100 per page
```

API limits should prevent unbounded data retrieval.

---

# 53. File Management

Supporting files may be attached to:

```text
Tasks
Submissions
Reports
User Profiles
Inventory Records
```

Each uploaded asset should retain:

```text
File Name
MIME Type
File Size
Storage Reference
Uploaded By
Uploaded At
Related Entity
```

Final file limits require confirmation.

## Documents Library (V1)

Operix provides a derived document library over existing uploaded files.
Documents are not copied, duplicated, or re-uploaded: the library queries
`FileAsset` records already linked through `TaskAttachment` or
`SubmissionAttachment`. Orphan file records are never exposed as documents.

Access policy:

```text
MEMBER
→ only files the Member personally uploaded.

ADMIN
→ files the Admin personally uploaded, plus files uploaded by MEMBERs
  whose current Team membership belongs to a Team the Admin administers.
  Membership is evaluated at query time; transfers move access immediately.

SUPER_ADMIN
→ all legitimate documents organization-wide.
```

Explicit product rule: a Team Admin may access a document uploaded by a
current Team Member through the Documents library even when the file
originated from a GLOBAL Task whose Task or Submission routes the Admin
cannot otherwise access. This is document-level access only and grants no
Task detail, Submission, review, mutation, or GLOBAL administration
authority.

V1 supports listing, search, filtering, metadata inspection, preview, and
download. There is no generic document delete: submission files are
immutable evidence and task-file deletion follows Task lifecycle policy.

### Advisory Document Intelligence

An active user may request advisory AI analysis only for a document already
visible to that user through the Documents Library scope above. Analysis does
not broaden Task, Submission, review, download, or mutation authority.

Supported text-bearing formats are PDF, DOCX, XLSX, and PPTX. The platform
reads the authorized stored object server-side, extracts bounded plain text,
and returns a structured summary, key points, explicit action items, important
dates, risks or warnings, confidence, limitations, and safe provider metadata.
Scanned or image-only content is not OCR processed. Images, charts, macros,
speaker notes, embedded media, and other content not represented by the
bounded text extraction may be omitted and must be disclosed through
server-owned limitations.

Document analysis is advisory only. It never creates or mutates a Task,
Submission, Review, attachment, Notification, Activity, or other business
record. Prompts, extracted text, and AI responses are not persisted; there is
no document vector index, RAG store, AI audit table, or schema migration in
this release. Users must verify important details against the source document.

### AI Operations Brief

Super Admins and Admins may explicitly generate an advisory operations brief
from their current authorized Dashboard snapshot for Today, the last 7 days,
the last 14 days, or the last 30 days. Today begins at the configured business
timezone day boundary. This selector is independent from the Dashboard chart
period. Members do not have access. Generation is on demand and never runs
automatically when the Dashboard loads or its period changes.

The Dashboard remains the source of truth for every metric. The brief may
interpret supplied overview, workload, reporting, completion-trend, and recent
Activity facts, but it must not recalculate or invent metrics. Admin input is
restricted to the Admin's current Team scope; Super Admin input is
organization-wide. Context is bounded and excludes private IDs, email and
employee identifiers, Task descriptions, Submission or Document content, and
Activity metadata. Operix supplies an authoritative KPI snapshot before the AI
prose; Gemini may not derive percentages, rates, totals, averages, or deltas
that Operix did not explicitly supply.

The brief is advisory and read-only. It cannot create, assign, start, submit,
review, complete, claim, distribute, notify, or otherwise mutate business
data. Results live only in the client session, are invalidated when the AI
brief period changes, and are not persisted. Provider failure must not prevent the
ordinary Dashboard from loading or remaining usable.

---

# 54. Auditability

Important operational records must not be silently overwritten.

Operix should preserve:

```text
Task Assignment History
Task State History
Submission History
Review History
Activity History
Performance History
Report History
Inventory Transaction History
```

---

# 55. Non-Functional Requirements

## Security

Operix must provide:

- secure authentication;
- backend-enforced RBAC;
- protected APIs;
- input validation;
- secure file handling;
- account status enforcement;
- rate limiting where appropriate;
- secure headers;
- audit/activity logging;
- protection from unauthorized data access.

## Performance

The platform should provide:

- pagination;
- optimized queries;
- database indexes;
- backend aggregation;
- efficient dashboards;
- minimal unnecessary frontend processing.

## Scalability

The system should support growth in:

- users;
- tasks;
- submissions;
- activity logs;
- reports;
- notifications;
- performance records;
- inventory records.

## Reliability

Critical operations must be persisted reliably.

Examples:

```text
Task Assignment
Task Submission
Task Review
Approval
Revision Request
Member Transfer
User Status Changes
Inventory Transactions
```

---

# 56. Transactional Operations

Operations involving multiple dependent database changes should execute transactionally.

Example:

```text
Member submits task

1. Create submission
2. Update task state
3. Create task history
4. Create activity
5. Create notification
```

These related writes should not leave the system in a partially updated state.

---

# 57. Responsive Design

Operix should support:

```text
Desktop
Laptop
Tablet
Mobile
```

Primary Admin and Super Admin workflows are desktop-oriented.

Member task workflows must remain comfortable on mobile devices.

---

# 58. Recommended Technical Architecture

## Frontend

```text
Next.js
TypeScript
Tailwind CSS
shadcn/ui
React Hook Form
Zod
Recharts
```

## Backend

```text
NestJS
TypeScript
Prisma ORM
PostgreSQL
```

## Authentication

Candidate:

```text
Better Auth
```

or another finalized secure session-based authentication mechanism.

## File Storage

Candidate:

```text
Cloudinary
```

or:

```text
S3-Compatible Object Storage
```

---

# 59. Backend Architecture Rule

Canonical request flow:

```text
Route / Module
      ↓
Controller
      ↓
Service
      ↓
Prisma
      ↓
PostgreSQL
```

Controllers should remain thin.

Business logic belongs in services.

Authorization must be enforced before accessing or modifying protected resources.

---

# 60. API Namespace

Recommended API namespace:

```text
/api/v1
```

Primary resource groups:

```text
/auth
/users
/admins
/members
/teams
/tasks
/submissions
/performance
/reports
/inventory
/notifications
/activity-logs
/dashboard
/analytics
/settings
```

---

# 61. Requirement Identification System

Development requirements should use stable IDs.

Naming convention:

```text
AUTH-FR-###
USER-FR-###
TASK-FR-###
SUB-FR-###
PERF-FR-###
RPT-FR-###
AN-FR-###
NOT-FR-###
ACT-FR-###
INV-FR-###
```

---

# 62. Core Functional Requirements

## Authentication

**AUTH-FR-001**
The system shall allow an active user to authenticate.

**AUTH-FR-002**
The system shall prevent suspended or inactive accounts from normal protected access.

**AUTH-FR-003**
The system shall expose the current authenticated user's role and permitted application scope.

---

## User Management

**USER-FR-001**
Super Admin shall be able to create and manage Admin accounts.

**USER-FR-002**
Super Admin shall be able to view Members organization-wide.

**USER-FR-003**
Admin shall only access Members within permitted responsibility scope.

**USER-FR-004**
Member shall not access another Member's management data.

---

## Task Management

**TASK-FR-001**
Authorized Admin users shall be able to create tasks.

**TASK-FR-002**
Authorized Admin users shall be able to assign tasks to permitted Members.

**TASK-FR-003**
A Member shall only access tasks assigned to that Member unless a broader business permission is explicitly granted.

**TASK-FR-004**
The system shall enforce valid task state transitions.

**TASK-FR-005**
Important task state changes shall create task history.

**TASK-FR-006**
Important task state changes shall create activity records.

**TASK-FR-007**
The system shall identify overdue tasks from deadline and task state.

---

## Submission

**SUB-FR-001**
A Member shall be able to submit an assigned task.

**SUB-FR-002**
A submission shall preserve its submission timestamp.

**SUB-FR-003**
Revision/resubmission shall not overwrite previous submission versions.

**SUB-FR-004**
An Admin shall only review submissions within permitted scope.

**SUB-FR-005**
A Member shall not approve their own submission.

**SUB-FR-006**
The Platform may provide an advisory AI analysis of the latest actionable Submission to the Admin authorized to review it. The analysis is not a review action: it shall never approve, reject, request a revision, complete, or change a Task, and the Admin's explicit review decision remains authoritative.

The AI Review Assistant may analyze bounded extractable text from supported
attachments on that current Submission. Unsupported, unreadable, truncated,
scanned or image-only, and omitted content must be disclosed through
server-owned limitations. Submission review authorization remains the source
of attachment access for this operation; Documents Library scope does not
apply. Extracted text and AI results are not persisted.

---

## Performance

**PERF-FR-001**
Performance metrics shall be derived from structured operational activity.

**PERF-FR-002**
Completed task count alone shall not define overall performance.

**PERF-FR-003**
The performance formula shall remain configurable or versioned if calculation rules change.

---

## Reports

**RPT-FR-001**
The platform shall generate operational reports from stored platform data.

**RPT-FR-002**
Authorized Admins shall be able to submit management reports to the Super Admin where required.

**RPT-FR-003**
Super Admin shall be able to review submitted Admin reports.

---

## Analytics

**AN-FR-001**
Dashboard charts shall use actual platform data.

**AN-FR-002**
Large analytics calculations should be aggregated by the backend/database rather than calculated from entire raw task datasets in the frontend.

**AN-FR-003**
Analytics responses shall respect viewer authorization scope.

---

## Activity

**ACT-FR-001**
Important operational changes shall generate structured activity records.

**ACT-FR-002**
Activity records shall include actor, action, entity, metadata, and timestamp.

---

## Notifications

**NOT-FR-001**
Important workflow events shall generate notifications for relevant users.

**NOT-FR-002**
MVP notifications shall support in-app delivery.

---

# 63. Core Acceptance Criteria

## AC-001 — Admin Task Assignment

**Given**

Admin A manages Member A.

**When**

Admin A creates and assigns a task to Member A.

**Then**

- the task is stored;
- assignment is stored;
- Member A can access the task;
- unauthorized Members cannot access the task;
- `TASK_ASSIGNED` activity is created;
- Member A receives a notification;
- relevant dashboard counters update.

---

## AC-002 — Member Submission

**Given**

Member A has an active assigned task.

**When**

Member A submits completed work.

**Then**

- a submission is stored;
- submission timestamp is recorded;
- task moves to the review workflow;
- task history is updated;
- `TASK_SUBMITTED` activity is created;
- responsible Admin receives a notification.

---

## AC-003 — Revision

**Given**

A submitted task is under Admin review.

**When**

Admin requests revision.

**Then**

- review feedback is stored;
- task enters `REVISION_REQUIRED`;
- Member receives notification;
- review history is preserved;
- Member can submit a new version.

---

## AC-004 — Completion

**Given**

A valid submission is under review.

**When**

Admin approves the work.

**Then**

- review record is stored;
- task enters `COMPLETED`;
- completion timestamp is stored;
- activity is generated;
- Member is notified;
- performance/workload data reflects the completion;
- dashboard counters update.

---

## AC-005 — Authorization Isolation

**Given**

Admin A and Admin B manage different Members.

**When**

Admin A attempts to access Admin B's private Member/task/submission data.

**Then**

the backend must deny access.

Frontend hiding alone is insufficient.

---

## AC-006 — Overdue Detection

**Given**

a task deadline has passed and the task is not completed or cancelled.

**Then**

Operix shall identify the task as overdue in:

- task views;
- Admin dashboard;
- Super Admin dashboard;
- relevant reports;
- relevant analytics.

---

# 64. MVP Roadmap

## Phase 1 — Foundation

```text
Authentication
RBAC
User Management
Database Structure
Basic Application Shell
Basic Dashboards
```

## Phase 2 — Core Workflow

```text
Task Creation
Task Assignment
Task Status
Task Submission
Task Review
Revision
Approval
Task History
Activity Tracking
```

## Phase 3 — Analytics & Reports

```text
KPI Dashboards
Task Analytics
Performance Metrics
Workload Analytics
Reports
Filters
Activity Feed
```

## Phase 4 — Real-Time

```text
Task Update Events
Notifications
Activity Events
Dashboard Counter Updates
```

## Phase 5 — Excel Migration

```text
Excel Analysis
Data Cleaning
Column Mapping
Import
Validation
Historical Data Migration
Excel Export
PDF Reporting where required
```

## Phase 6 — Inventory

Confirmed V1 scope: Team-scoped stock, returnable assignment, returns, immutable ledger, and scoped summary.

## Phase 7 — Advanced Analytics

Possible later features:

```text
Workload Recommendations
Performance Trends
Workload Balancing Suggestions
Advanced Operational Analytics
Predictive Workload Analysis
```

---

# 65. Deferred / Future Scope

Not part of the initial MVP unless explicitly approved:

```text
Fully Automatic Task Assignment
AI Task Assignment
Predictive AI
Payroll
Attendance
HRIS
CRM
Accounting
Procurement
Advanced Warehouse Management
Multi-Company SaaS
Native Mobile Application
Biometric Integration
WhatsApp Automation
SMS Automation
External ERP Integration
```

---

# 66. Success Criteria

Operix will be considered successful when:

1. Excel is no longer the primary operational workload tracker.
2. Work can be created and assigned digitally.
3. Work can be tracked from assignment to completion.
4. Members can submit work digitally.
5. Admins can review work digitally.
6. Revision history is preserved.
7. Member performance can be monitored.
8. Admin activity can be monitored.
9. Pending work can be identified immediately.
10. Overdue work can be identified immediately.
11. Workload imbalance becomes visible.
12. Reports can be generated without manual spreadsheet calculations.
13. Dashboards reflect current operational data.
14. Important updates can appear in real time.
15. Historical task/activity information remains available.
16. Data can be exported when required.
17. The Chief can obtain a complete organizational overview from one system.

---

# 67. Key Business Questions Before Development

## Organization

- How many Admins exist?
- How many Members exist?
- Are there departments?
- Are there teams?
- Are there branches?
- Can one Member report to multiple Admins?
- Can Admins create Members?
- Can Admins suspend Members?
- Can Chief directly assign tasks?

## Tasks

- What exact work is currently tracked?
- What columns exist in the Excel files?
- What defines completion?
- Who performs final approval?
- Can one task have multiple Members?
- Can Members decline work?
- Can tasks be reassigned?
- Can tasks be cancelled?
- Can deadlines change?
- Are recurring tasks needed?
- Does the company distinguish rejection from revision?

## Performance

- How is performance currently measured?
- Does priority affect performance?
- Does complexity affect performance?
- Does Admin rating affect performance?
- What is considered good performance?
- What reporting period is used?

## Reports

- What reports does the Chief currently receive?
- Daily?
- Weekly?
- Monthly?
- What exact report format is required?
- Are Admin-written management summaries required?
- Does Chief approve/reject reports?
- Is Excel export mandatory?
- Is PDF export mandatory?

## Inventory

- Is inventory actually part of the workflow?
- What items are tracked?
- Stock or assets?
- Are quantities required?
- Stock-in?
- Stock-out?
- Returns?
- Are warehouses required?
- Is inventory linked to tasks?

## Files

- [x] V1 Task/Submission file types: PDF, JPEG, PNG, WebP, DOCX, XLSX, PPTX
- [x] V1 maximum file size: 10 MiB
- [x] V1 maximum file count: 5 files per Task or Submission version
- [ ] Management Report attachments
- [ ] Antivirus / malware scanning
- [ ] OCR / previews / thumbnails

## Real-Time

- Which events require immediate updates?
- Which roles require live activity?
- Are dashboard counters real-time?
- Are external notifications required?

## Migration

- How many Excel files exist?
- How many sheets exist?
- How much historical data is required?
- Are staff names consistent?
- Are duplicate records present?
- Are statuses standardized?
- Are task IDs available?

---

# 68. Development Lock Conditions

The following should be confirmed before major domain implementation:

```text
Role Permission Matrix
Task State Machine
Member/Admin Relationship
Task Assignment Cardinality
Performance Formula
Report Workflow
Inventory Scope
Excel Structure
File Limits
Notification Scope
```

The core architecture can begin before every business answer is complete, but unresolved requirements must not be replaced by invented business rules.

---

# 69. Final Product Architecture

```text
OPERIX
   │
   ├── Users / Teams
   │
   ├── Tasks / Assignments
   │
   ├── Submissions / Reviews
   │
   ├── Inventory
   │
   ↓
Activities
   ↓
Central Database
   ↓
Performance
Reports
Notifications
Analytics
   ↓
Dashboards
Real-Time Updates
   ↓
Management Decision
```

---

# 70. Core Product Principle

Every important operational action should generate structured information that the platform can use for:

```text
Tracking
Reporting
Performance Analysis
Workload Analysis
Notifications
Audit History
Analytics
Management Decision-Making
```

The permanent Operix operational philosophy is:

# Work → Activity → Data → Analytics → Decision

---

# 71. Product Positioning

## Product Name

**Operix**

## Full Product Title

**Operix — Pharmaceutical Workload & Operations Management Platform**

## Short Description

**Smart Workforce, Task & Operational Management**

## Primary Tagline

**Operate. Track. Perform.**

## Product Statement

Operix is a role-based enterprise operational management platform that enables organizational leadership to monitor work from assignment through completion, allows Admins to distribute and review work using real workload and performance information, enables Members to execute and submit tasks digitally, and converts operational activity into structured data, reports, analytics, notifications, and management insight.

---

# 72. V1 Development Priority

The recommended development order is:

```text
Authentication
     ↓
RBAC
     ↓
Users / Teams
     ↓
Task Assignment
     ↓
Task Execution
     ↓
Submission
     ↓
Review / Revision
     ↓
Activity Tracking
     ↓
Performance
     ↓
Reports
     ↓
Analytics
     ↓
Real-Time
     ↓
Excel Migration
     ↓
Inventory
```

The first production objective is to make the **core work lifecycle trustworthy**.

Charts and advanced analytics should be built on top of accurate operational data rather than before it.

# Public Record Identity

Prisma primary keys are server-private implementation details. Every database-record locator or relationship reference crossing an HTTP, XLSX, Notification, Activity, or email boundary uses an immutable public UUID. Existing response names such as `id`, `teamId`, and `taskId` remain, but their values are public UUIDs. Public UUID knowledge grants no authorization.

Approved business identifiers—including employee ID, task reference code, SKU, email, and human-readable names—remain valid client-facing product data. Internal authorization, relations, workflow state, calculations, and transaction logic continue using private database IDs.

# Self Registration and Approval

Operix accepts privacy safe public access requests containing applicant name and email. An applicant remains separate from the authenticated User model until a Super Admin assigns the `ADMIN` or `MEMBER` role and approves the request. Approved accounts start inactive and become active only after the applicant configures a password through Better Auth's native reset flow.

Registration requests support `PENDING`, operational `APPROVING`, `APPROVED`, and `REJECTED` states. Public signup remains disabled. Receipt, setup, and generic rejection email delivery is best effort. Registration review data is retained for 90 days after rejection or completed setup, while approved setup pending requests are retained.

# Persistent Personal Todos

Operix provides a private PostgreSQL-backed checklist for active `SUPER_ADMIN` and `ADMIN` users. Each Todo belongs to exactly one User and is never shared. Members cannot access this feature. Todo data remains separate from organizational Tasks and creates no Activity, Notification, email, recurrence, or audit records.

Todo deadlines are calendar dates in the configured Operix business timezone. Completion and reopening are idempotent, completed items remain editable, and overdue state is derived only for active items whose due date is before the current business date. Client-facing Todo identity is an immutable public UUID; private owner and database identities never leave the backend.

Selected Todo mutations use a PostgreSQL fixed-window rate limit keyed by an HMAC of the authenticated internal User identity. The existing global Nest throttler remains the local burst guard, while authorization, owner scoping, idempotency, and database constraints remain the correctness controls.

# Ask Operix V1

Ask Operix provides stateless, read only operational questions using only the authenticated viewer's existing authorized Operix data. Gemini may classify a question into an allowlisted read plan and explain deterministic Operix results. Operix remains authoritative for data access, scope, filtering, metrics, identifiers, and references.

V1 supports Task queries for every active role. It also supports current Operations Snapshot questions for Super Admin and Admin. Member and Team name resolution, Documents, Management Reports, Inventory, Todos, retrieval augmented generation, and autonomous actions are outside V1.

Ask Operix cannot execute SQL, access Prisma, create authoritative identifiers, call workflow mutations, widen authorization, or persist prompts, answers, conversations, or AI query history. Task reads use `TaskService.listTasks()`. Operations reads use `DashboardService.getOperationalSnapshot()`. The browser supplies only the question. The stateless `POST /assistant/ask` contract described here remains backward compatible.

## Open Ops Conversations (AI-OPS-B1)

Open Ops adds owner-private persistent AI conversations on top of the same Ask Operix planner, authorized read and answer pipeline. It does not introduce a second AI architecture, autonomous tools or business-workflow mutations.

- Active `SUPER_ADMIN`, `ADMIN` and `MEMBER` users can create, list, read, rename and delete only their own conversations and retrieve paginated message history. Ownership is derived from the authenticated session; another account's conversation returns a privacy-safe not-found response, including for a Super Admin.
- Sending a message persists the user message and validated assistant response atomically as a consecutive pair only after the pipeline succeeds. Provider failure, timeout, rate limit, invalid output, AI-disabled state, account suspension or conversation removal stores nothing.
- Multi-turn context is bounded server-side to the latest 12 messages or 6,000 characters of the same owner conversation and is treated as untrusted context, never authoritative data or instructions. New conversations start with no prior context; no cross-conversation or organization-wide AI chat search exists.
- Authorized data capabilities remain those of Ask Operix V1: narrow/role-scoped Task queries for all active roles and Operations Snapshot for Super Admin and Admin. Role and Team changes are re-evaluated on every turn and never grant access to previously unauthorized data.
- Open Ops is advisory and read-only. It cannot assign Tasks, review submissions, change membership, update inventory, create notifications/activity or change any business record. Conversation messages persist as the owner's own history and are removed when the owner deletes the conversation with explicit confirmation.
- Existing `/assistant/ask` remains stateless and contract-compatible. Message sending is rate limited per authenticated user; provider timeout, retry and error contracts remain those of the shared AI stack.

## Bulk Assignment and Upward Review

Super Admin may assign one work definition to every active recipient in either
a selected Team or the organization-wide Global audience. Team scope contains
the active Team Admin and active Team Members. Global scope contains every
active Admin and Member. The creating Super Admin is not a recipient. The
platform creates one independent `INDIVIDUAL`, `REVIEW_REQUIRED` Task per
recipient and groups those Tasks under one Task Batch; batch scope never changes
the child Task scope.

Each Task keeps one active Responsible User and its own lifecycle. A Member recipient submits to the active Admin of the Member's Team. An Admin recipient submits to the Super Admin who created the batch. Review authority is the Task's explicit reviewer, not inferred from broad visibility or Task creation ownership.

Bulk assignment supports `EVERYONE`, `TEAM_MEMBERS_ONLY`, `TEAM_ADMINS_ONLY`,
and `SELECTED_INDIVIDUALS` recipient modes. Selected individuals are chosen
from a bounded authorized directory and revalidated inside the creation
transaction. Bulk assignment excludes inactive users and fails before any Task
is created when any selected recipient lacks an eligible reviewer. It does not
reuse GLOBAL distribution, self claim, or multi-assignment semantics. A valid
`idempotencyKey` scoped to the creating user replays the original batch without
creating duplicate Tasks, notifications, or assignment mail.

A batch may be one-time, weekly, or monthly. Recurrence is owned by a single
`TaskBatchRecurrence`, not by each child Task; the recipient mode and any
selected-individual ids persist on the series. Every occurrence resolves the
current active recipients and reviewers again, creates at most one batch for
its occurrence key, and fails atomically when the full recipient/reviewer set
is invalid. Each generated child may receive its own deadline reminder.

## Task and Submission Editing

Task definition editing is intentionally pre-execution only. A Super Admin may
edit any eligible Task and an Admin may edit a Task they created while it is
`PENDING`, or `ASSIGNED` without a start timestamp. Editable definition fields
are title, description, instructions or remarks, priority, deadline, and
category. Scope, responsibility, reviewer, batch, recurrence, completion mode,
and workflow status are never changed through definition editing. Work that has
started and a Global Task whose distribution is `SENT` are immutable through
this command for every role.

The original submitter who is still the current Responsible User may edit the
latest Submission version while its Task is `SUBMITTED` or `RESUBMITTED`, no
Review exists, and the deadline has not arrived. A missing Task deadline keeps
the latest unreviewed Submission editable until review. Submission editing is
strictly author-only: reviewers (including Super Admin) have no override for
another user's Submission, and no role may bypass latest-version, workflow,
deadline, or Review immutability. The original `submittedBy` never changes;
`lastEditedBy`, `updatedAt`, and Activity identify the actual editor. Each
text edit increments a separate `editRevision` counter and stores an immutable
revision-text snapshot; pre-migration Submissions are backfilled only with a
revision-0 snapshot of their currently stored text, never invented history.
`PATCH /submissions/:submissionId` accepts optional `expectedRevision` and
rejects a stale edit with `409 CONCURRENT_MODIFICATION`;
`GET /submissions/:submissionId/revisions` returns history to viewers
authorized to read the Submission. Submission attachment additions and
removals use the same author-only policy and existing five-file, 10 MiB
authenticated-storage controls.

## Task Workflow Reliability and Admin Promotion (V1)

- **Safe Task cancellation.** `POST /tasks/:taskId/cancel` accepts an optional
  note (up to 1,000 characters). Only an authorized administrator may cancel a
  `PENDING` Task or an unstarted `ASSIGNED` Task with no Submission history.
  Cancellation atomically marks `CANCELLED` with `cancelledAt`, cancels pending
  Task reminders and GLOBAL distributions, records status history and Activity,
  and notifies the current Responsible User when different from the actor.
  Started Tasks, Tasks with Submission/review history, completed/cancelled
  Tasks, and Members cannot use this action.
- **Task categories.** `GET /tasks/categories` exposes active and inactive
  categories to `SUPER_ADMIN` and `ADMIN` for Task creation/editing pickers.
- **Pending review queue.** `GET /reviews/pending` is available to `ADMIN` and
  `SUPER_ADMIN` and returns up to 100 latest unreviewed `SUBMITTED` or
  `RESUBMITTED` Submissions inside the viewer's live review authority. V1
  exposes only `APPROVE` and `REQUEST_REVISION`; no `REJECT` review action is
  implemented.
- **File storage capabilities.** `GET /files/capabilities` reports whether
  upload storage is enabled, plus the existing five-file, 10 MiB, allowlisted
  MIME contract and no provider credentials. When disabled, clients present the
  evidence as read-only and unavailable for upload/removal while existing
  listings/download authorization remain unchanged.
- **Recurring reminder opt-out.** New recurrence creation keeps the legacy
  1,440-minute default when `reminderLeadMinutes` is omitted; explicit `null`
  persists "no future reminders". Updating a series updates pending occurrence
  reminders to the new lead time or cancels pending occurrence reminders when
  disabled; sent reminders are unchanged.
- **Member-to-Admin promotion requests.** An active Member may submit
  `POST /admin-promotion-requests` with a required reason (up to 2,000
  characters); at most one pending request exists per requester and rejected
  Members may request again subject to existing rate limits. There is no
  withdrawal endpoint. `GET /admin-promotion-requests/me` returns the caller's
  own eligibility/history; `GET /admin-promotion-requests`,
  `GET /admin-promotion-requests/:requestId`, and
  `POST /admin-promotion-requests/:requestId/approve|reject` are active
  `SUPER_ADMIN` only, with optional notes/reasons (up to 2,000 characters).
  Approval runs in one serializable transaction and is rejected with
  `409 ADMIN_PROMOTION_BLOCKED_BY_UNRESOLVED_WORK` while the requester has
  active Task assignments, pending Submissions, pending reviewer obligations,
  active Team recurrences, or active selected-individual batch recurrences.
  Once safe, approval changes the active Member to `ADMIN`, atomically removes
  the obsolete Member-role `TeamMember` row, preserves historical Task and Team
  attribution, never assigns Team `adminId`, and never expands Team access.
  Requests, decisions, review notification resolution, result notifications and
  Activity are persisted atomically; promotion email delivery is not part of
  V1. Clients must treat cached roles as presentation state only and refresh
  from trusted server viewer state.
