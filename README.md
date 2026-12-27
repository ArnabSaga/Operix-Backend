<div align="center">

# Operix Backend

### Pharmaceutical Workload & Operations Management Platform — API

**Secure workflows, auditable data, and derived intelligence behind every Operix decision.**

A production-oriented NestJS 11 REST and Socket.IO backend for role-scoped task operations, submissions and reviews, reporting, analytics, real-time collaboration, Excel migration, inventory, and advisory AI.

<br />

[![Node.js](https://img.shields.io/badge/Node.js-22.12%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?style=for-the-badge&logo=nestjs&logoColor=white)](https://nestjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-13%2B-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?style=for-the-badge&logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Better Auth](https://img.shields.io/badge/Auth-Better_Auth-111827?style=for-the-badge)](https://www.better-auth.com/)
[![Socket.IO](https://img.shields.io/badge/Socket.IO-4.8.4-010101?style=for-the-badge&logo=socketdotio&logoColor=white)](https://socket.io/)
[![Jest](https://img.shields.io/badge/Testing-Jest_30-C21325?style=for-the-badge&logo=jest&logoColor=white)](https://jestjs.io/)
[![Status](https://img.shields.io/badge/Status-V1_API-0F766E?style=for-the-badge)](#scope--boundaries)

<br />

[Health Endpoint](#local-api-urls) · [Swagger UI](#local-api-urls) · [API Contracts](#request--response-contracts) · [Prisma Schema](./prisma/schema/schema.prisma) · [Product Requirements](./resource/PRD.md)

<sub>Local API: <code>http://localhost:5000/api/v1</code> · Swagger: <code>http://localhost:5000/api/docs</code> when enabled. No production deployment URL is configured in this repository.</sub>

</div>

---

## Table of Contents

- [Project Overview](#project-overview)
- [Architecture](#architecture)
- [Authentication, Authorization & Scope](#authentication-authorization--scope)
- [Task Lifecycle, Assignment & Review Rules](#task-lifecycle-assignment--review-rules)
- [API Endpoints](#api-endpoints)
  - [Conventions](#conventions)
  - [Health & Authentication](#health--authentication)
  - [Registration & Onboarding](#registration--onboarding)
  - [Profile](#profile)
  - [Admins, Members & Teams](#admins-members--teams)
  - [Tasks, Recurrence & Attachments](#tasks-recurrence--attachments)
  - [Submissions, Reviews & Files](#submissions-reviews--files)
  - [Todos](#todos)
  - [Operix Connect](#operix-connect)
  - [AI & Open Ops](#ai--open-ops)
  - [Activity & Notifications](#activity--notifications)
  - [Performance, Dashboard & KPI](#performance-dashboard--kpi)
  - [Management Reports](#management-reports)
  - [Documents](#documents)
  - [Inventory V1](#inventory-v1)
  - [Excel Import & Export](#excel-import--export)
  - [Internal Automation](#internal-automation)
- [Request & Response Contracts](#request--response-contracts)
- [Database Relationships & Migration Workflow](#database-relationships--migration-workflow)
- [Open Ops AI Architecture & Boundaries](#open-ops-ai-architecture--boundaries)
- [Environment Variables](#environment-variables)
- [Installation & Local Setup](#installation--local-setup)
- [Testing](#testing)
- [Error Handling & Operational Troubleshooting](#error-handling--operational-troubleshooting)
- [Security, Configuration & Deployment](#security-configuration--deployment)
- [Available Scripts](#available-scripts)
- [Repository Structure](#repository-structure)
- [Scope & Boundaries](#scope--boundaries)
- [Further Documentation](#further-documentation)

---

## Project Overview

**Operix Backend** is the API and real-time service for Operix, a pharmaceutical workload and operations management platform. It replaces spreadsheet-driven operational tracking with one governed system of record.

### Core responsibilities

- **Authentication & identity** — Better Auth session cookies, Operix viewer resolution, account status enforcement, and public UUID identity.
- **Role & Team authorization** — server-side guards and scope policies for `SUPER_ADMIN`, `ADMIN`, and `MEMBER`.
- **Workflow integrity** — task lifecycle, assignment/claim/release, recurrence, GLOBAL distribution, submissions, reviews, revision flow, management reports, and inventory ledger.
- **Auditability & evidence** — status history, Activity feed, immutable submission/report versions, attachment metadata, inventory transactions, and notifications.
- **Derived analytics** — dashboard overview, workload, trends, top contributors, performance metrics, KPI workspace, objectives, and targets.
- **Real-time collaboration** — Operix Connect REST and Socket.IO transport with PostgreSQL as source of truth and REST reconciliation.
- **Advisory AI** — feature-flagged, read-only Ask Operix and Open Ops conversations plus task, submission, document, dashboard, and Connect summary assistance.
- **Migration & export** — Excel previews, error workbooks, controlled historical import, and formula-safe XLSX exports.

### Product principle

```text
Work → Activity → Data → Analytics → Decision
```

### Engineering focus

The backend is designed around **scoped authorization**, **transactional workflow integrity**, **privacy-safe not-found behavior**, **idempotent operations**, **validated DTOs**, **safe file handling**, **consistent errors**, and **analytics derived from the database source of truth**. It is intentionally not a demo CRUD API.

---

## Architecture

Operix Backend is a modular **NestJS 11** application using **Prisma 7** over **PostgreSQL** and Better Auth for session authentication. All REST routes use the global prefix `/api/v1`; Connect real-time uses the Socket.IO namespace `/connect` on the same HTTP server.

```mermaid
flowchart TD
  Client["Operix Frontend · Next.js 16"] -->|"REST /api/v1 · session cookie"| HTTP["NestJS HTTP Layer"]
  Client <-->|"Socket.IO /connect"| Gateway["Connect Socket.IO Gateway"]

  HTTP --> Guards["ViewerContextGuard → AccountStatusGuard → OperixRoleGuard"]
  Guards --> Controller["Thin Controller · DTO + Public UUID Validation"]
  Controller --> Service["Domain Service · Scope Checks · Transactions"]
  Service --> Prisma["Prisma 7"]
  Prisma --> PG[("PostgreSQL")]
  Service --> Activity["Activity / Notification Writers"]
  Service --> Storage["Storage Abstraction · Cloudinary"]
  Service --> Mail["SMTP · Nodemailer + EJS"]
  Service --> AI["AI Service → Gemini Provider"]
  Gateway --> Service
  Cron["Internal Cron Endpoints"] --> Service
```

### Module map

| Module              | Responsibility                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`              | Better Auth integration, viewer context, role/account guards, Super Admin seed helpers                                                 |
| `registration`      | Public access requests, Super Admin approval/rejection/setup resend, cleanup cron                                                      |
| `user-management`   | Admin and Member account management, status controls, member transfer                                                                  |
| `team`              | Team ownership, directory, membership, Admin reassignment                                                                              |
| `profile`           | Self-service read and permitted own-profile update                                                                                     |
| `admin-promotion`   | Member-to-Admin promotion requests, Super Admin review and atomic role/Team-membership transition                                      |
| `task`              | Task CRUD, assignment, claim/release, lifecycle, recurrence, GLOBAL distribution, bulk creation, attachments, AI draft/recommendations |
| `submission`        | Versioned submissions, review decisions, revision flow, evidence attachments, advisory AI review                                       |
| `todo`              | Owner-private checklist items for Super Admin and Admin users                                                                          |
| `notification`      | In-app notification inbox, unread counts, read state                                                                                   |
| `activity`          | Scoped Activity feed                                                                                                                   |
| `assistant`         | Ask Operix and owner-private Open Ops AI conversations                                                                                 |
| `connect`           | Channels, direct messages, search, presence, reactions, read state, AI summaries, Socket.IO transport                                  |
| `dashboard`         | Role-aware overview, workload, KPI comparison, trends, top contributors, AI brief                                                      |
| `kpi`               | KPI workspace, task-backed objectives, monthly targets                                                                                 |
| `performance`       | Member and Team performance metrics                                                                                                    |
| `management-report` | Admin-submitted reports, immutable versions, Super Admin review                                                                        |
| `document`          | Scoped document repository and advisory document AI analysis                                                                           |
| `import`            | Legacy Member and historical Task workbook previews, error reports, controlled imports                                                 |
| `export`            | Dynamic formula-safe XLSX exports                                                                                                      |
| `file`              | Authorized proxied file downloads and safe storage capability reporting                                                                |
| `inventory`         | Categories, items, stock movements, returnable assignments, returns, ledger, summary                                                   |
| `health`            | Health endpoint                                                                                                                        |

### Shared infrastructure

`src/shared/` provides cross-cutting concerns used by feature modules:

- `auth/` — viewer context, account status, role guards, request viewer types
- `errors/` — `AppException`, error codes, API error contract
- `filters/` — global exception filter with secret-redacting logs
- `pagination/` — normalized pagination and response metadata
- `rate-limit/` — global throttler, per-user throttler, distributed PostgreSQL todo limits
- `identity/` — public UUID validation and mapping
- `file-storage/` — storage provider abstraction and Cloudinary implementation
- `spreadsheet/` — XLSX parsing, validation, and formula-safe generation
- `mail/` — SMTP mail service and EJS templates
- `ai/` — provider-neutral AI service, deadline budget, Gemini provider, error mapping
- `realtime/` — Connect Socket.IO adapter and authentication/origin checks
- `notification/`, `activity/`, `document-text/`, `time/`, `database/` — shared domain infrastructure

### Request lifecycle

```text
Client request
  → Global prefix /api/v1
  → Helmet + CORS allowlist
  → ViewerContextGuard (Better Auth session → Operix viewer)
  → AccountStatusGuard (ACTIVE only)
  → OperixRoleGuard (role metadata)
  → ValidationPipe (transform, whitelist, forbidNonWhitelisted)
  → PublicIdentifierValidationPipe (public UUID route params)
  → Controller → Service
  → Scope / ownership / workflow checks
  → Prisma query or serializable transaction
  → Activity / Notification / post-commit realtime event
  → Safe response mapper
  → Global exception filter on errors
```

---

## Authentication, Authorization & Scope

### Roles

Only three canonical backend roles exist:

```text
SUPER_ADMIN   → organization-wide visibility and governance
ADMIN         → Team-scoped management, execution oversight, reports
MEMBER        → assigned/available work, submissions, scoped visibility
```

### Session & viewer contract

- Better Auth session cookies authenticate requests.
- `GET /api/v1/viewer/me` is the single source of truth for Operix identity and authorization context.
- Viewer response shape:

```json
{
  "userId": "public-uuid",
  "role": "SUPER_ADMIN | ADMIN | MEMBER",
  "status": "ACTIVE | INACTIVE | SUSPENDED",
  "scope": { "type": "GLOBAL" }
}
```

`ADMIN` scope is `{ "type": "ADMIN", "teamIds": ["..."] }`; `MEMBER` scope is `{ "type": "MEMBER", "teamId": "..." | null }`.

### Guards & enforcement

| Guard                       | Enforcement                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| `ViewerContextGuard`        | Resolves authenticated session user into `OperixViewer`; missing session → `401 AUTH_REQUIRED` |
| `AccountStatusGuard`        | Allows only `ACTIVE`; inactive/suspended → `403 ACCOUNT_INACTIVE` / `ACCOUNT_SUSPENDED`        |
| `OperixRoleGuard`           | Enforces `@RequireRoles(...)` metadata; unauthorized role → `403 FORBIDDEN`                    |
| `OperixThrottlerGuard`      | Global address-keyed rate limit; standardized `429 RATE_LIMITED` with `Retry-After`            |
| `OperixUserThrottlerGuard`  | Per-authenticated-user limit for expensive routes such as AI and Connect summaries             |
| `DistributedRateLimitGuard` | PostgreSQL-backed per-user limits for selected Todo mutations                                  |

### Scope & privacy rules

- Team-bound resources are checked against current Team membership/admin relationship, not only historical ownership.
- Cross-team and cross-user access fails closed with privacy-safe not-found responses where appropriate.
- Super Admin has organization-wide operational visibility, with explicit exceptions (for example, Connect does not grant implicit access to unrelated private DMs/unjoined channels).
- Frontend guards improve UX; backend guards and service checks are the security boundary.
- Public Better Auth self-signup is disabled. Access requests are approved by `SUPER_ADMIN`; approval creates an inactive account and a password setup flow; setup activates only registration-linked accounts.

### Public identifier contract

Database primary keys remain private. API route parameters and response `id` / `*Id` fields use PostgreSQL-generated public UUIDs. Services translate public UUIDs to internal IDs before scope checks and business operations. Employee IDs, task reference codes, SKUs, emails, and names remain business identifiers.

---

## Task Lifecycle, Assignment & Review Rules

### Canonical task state machine

```text
PENDING → ASSIGNED → IN_PROGRESS → SUBMITTED → UNDER_REVIEW → COMPLETED
                                           └──────────────→ REVISION_REQUIRED → RESUBMITTED → UNDER_REVIEW
```

Exceptional terminal state: `CANCELLED`. `OVERDUE` is a derived condition (`dueAt < now` and status not `COMPLETED`/`CANCELLED`), not a stored status. Arbitrary status mutation is not exposed; explicit lifecycle actions are used.

### Ownership & responsibility

- `Task.createdById` is the immutable Owner.
- `TaskAssignment.responsibleUserId` is the current Responsible User.
- Only the current Responsible User may start a Task.
- A `DIRECT` Task in `IN_PROGRESS` with an active assignment may be completed by the Responsible User, by Super Admin override, or by the current Team Admin for a `TEAM` Task. Team Admin override does not apply to `GLOBAL` Tasks; administrative completion does not transfer responsibility.
- Team-bound Task administrative authority follows the current Team Admin relationship; Teamless Task authority follows the creator/named rules.

### Scopes, recurrence & distribution

- `TEAM` Tasks belong to a Team; `GLOBAL` Tasks are Super Admin-created, `DIRECT` only, and may optionally distribute in-app notifications to active users.
- Recurring Tasks are `DIRECT` weekly/monthly series with one persisted reminder per occurrence; `reminderLeadMinutes: null` disables future reminders, omitted values keep the 1,440-minute default on creation, and updates affect future series defaults only.
- Recurring `GLOBAL` Tasks may create one distribution per occurrence.
- Member self-claim is opt-in, one-time, unassigned-only, non-recurring, and cleared by administrative assignment.
- Voluntary release applies only to unstarted `ASSIGNED`, non-recurring, explicit `GLOBAL`/`TEAM` work personally claimed by the current Responsible User.
- Safe cancellation applies only to authorized administrators on `PENDING` or unstarted `ASSIGNED` Tasks with no Submission history; cancellation atomically closes pending reminders/distributions, audits, and notifies the responsible user.
- Task categories are served by `GET /tasks/categories` for `SUPER_ADMIN`/`ADMIN` create/edit pickers.
- Bulk task creation supports `EVERYONE`, `TEAM_MEMBERS_ONLY`, `TEAM_ADMINS_ONLY`, and `SELECTED_INDIVIDUALS` recipient modes, explicit recipient preview, optional creator-scoped `idempotencyKey` replay, and Team/Global scope rules enforced in the creation transaction.

### Submission & review rules

- Submissions are versioned; each submitted attempt is preserved. Submission text edits increment a separate `editRevision` and store immutable revision snapshots, with optional `expectedRevision` optimistic-concurrency checks.
- `REVIEW_REQUIRED` Tasks move through `SUBMITTED` / `RESUBMITTED` → `UNDER_REVIEW` → `COMPLETED` or `REVISION_REQUIRED`.
- Review authority: current Team Admin for Team-bound Tasks; named reviewer for Teamless Tasks. Super Admin authority follows the same backend policy. V1 exposes only `APPROVE` and `REQUEST_REVISION`, no `REJECT` review action.
- `GET /reviews/pending` returns the viewer's authorized pending-review queue (latest unreviewed `SUBMITTED`/`RESUBMITTED` Submissions).
- Submission editing is author-only in eligible workflow/deadline windows and latest version only; reviewers including Super Admin have no edit override for another user's Submission.
- Submission attachments follow the same author-only edit policy; Task attachments are shared reference files with role/uploader/lifecycle/distribution-window rules.
- Task and Submission file downloads are proxied through `GET /api/v1/files/:fileId/download`; `GET /api/v1/files/capabilities` reports safe upload capability without provider credentials when storage is enabled or disabled.
- Active Members may request promotion to Admin through `/admin-promotion-requests`; Super Admin approval is atomic, blockers protect unresolved work, obsolete Member-role Team membership is removed, and historical attribution and Team access boundaries are preserved.

### Management Reports

- Admin-submitted reports are distinct from system-generated analytics.
- Draft/revision-required reports are editable; submission creates an immutable version; Super Admin approves or requests revision.

### Inventory V1

- Categories are global; Items are Team-scoped; stock changes use audited stock-in/out/adjustment endpoints.
- Returnable Items support assignment to Members and partial/full returns; every movement writes an immutable ledger transaction.
- Procurement, suppliers, purchase orders, batch/lot, expiry, serial/barcode, valuation, and warehouse accounting are out of scope.

---

## API Endpoints

All routes below are relative to the global prefix:

```text
/api/v1
```

Every route in these tables was checked against its NestJS controller. Better Auth native routes are documented from the configured Better Auth integration and frontend contract. Interactive schemas are available at `/api/docs` when `SWAGGER_ENABLED=true`.

### Conventions

- **Authentication:** Better Auth session cookie; protected routes require an active viewer.
- **Content type:** JSON unless noted as `multipart/form-data` or binary download/XLSX.
- **Identifiers:** public UUIDs in routes and response IDs.
- **Validation:** DTOs use `class-validator`; global pipe rejects unknown fields.
- **Pagination:** `page`/`limit` query parameters; default `page=1`, `limit=20`, max `limit=100` unless a module specifies a stricter cap.
- **No billing/subscription API:** Operix V1 is an internal operations platform.

### Health & Authentication

| Method | Route                          | Purpose                                     | Request / response notes                                            |
| ------ | ------------------------------ | ------------------------------------------- | ------------------------------------------------------------------- |
| `GET`  | `/health`                      | Service health check                        | Public; returns health status.                                      |
| `POST` | `/auth/sign-in/email`          | Better Auth email/password sign-in          | JSON credentials; sets session cookie.                              |
| `GET`  | `/auth/get-session`            | Better Auth session/profile presentation    | Cookie-authenticated; optional presentation data only.              |
| `POST` | `/auth/sign-out`               | Clear session                               | Cookie-authenticated.                                               |
| `POST` | `/auth/request-password-reset` | Non-enumerating reset request               | JSON `{ email, redirectTo }`; generic response.                     |
| `POST` | `/auth/reset-password`         | Complete password reset or first-time setup | JSON `{ token, newPassword }`; validated policy.                    |
| `GET`  | `/viewer/me`                   | Resolve Operix viewer context               | Cookie-authenticated; returns public identity, role, status, scope. |

> Native Better Auth routes are mounted under `/auth/*`; the frontend calls them through the configured `/api/v1` base URL.

### Registration & Onboarding

| Method | Route                                            | Purpose                             | Request / response notes                                                                                                                                |
| ------ | ------------------------------------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/registration-requests`                         | Submit public portal-access request | Public, HMAC rate-limited. DTO: `name` (1–200), `email` (valid email, ≤320). Returns generic accepted response.                                         |
| `GET`  | `/registration-requests`                         | List access requests                | `SUPER_ADMIN`; filters/pagination (`status`, `q`, page/limit).                                                                                          |
| `GET`  | `/registration-requests/:requestId`              | Read one request                    | `SUPER_ADMIN`; public UUID parameter.                                                                                                                   |
| `POST` | `/registration-requests/:requestId/approve`      | Approve applicant                   | `SUPER_ADMIN`. DTO: `role` (`UserRole`), optional `employeeId` (≤100), `designation` (≤200), `teamId` (UUID v4). Creates inactive account + setup flow. |
| `POST` | `/registration-requests/:requestId/reject`       | Reject applicant                    | `SUPER_ADMIN`. DTO: `reason` (1–2000).                                                                                                                  |
| `POST` | `/registration-requests/:requestId/resend-setup` | Resend setup link                   | `SUPER_ADMIN`.                                                                                                                                          |
| `GET`  | `/internal/cron/registration-cleanup`            | Clean up stale registration records | Bearer `CRON_SECRET`; scheduled via `vercel.json` at `00:15`.                                                                                           |

### Profile

| Method  | Route      | Purpose                          | Request / response notes                                                                                                                           |
| ------- | ---------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`   | `/profile` | Read caller's own stored profile | Authenticated.                                                                                                                                     |
| `PATCH` | `/profile` | Update permitted own fields      | DTO allowlist only: optional `name` (1–120), `designation` (≤120 or null). Extra fields such as role/status/email/team are rejected by validation. |

### Admins, Members & Teams

| Method  | Route                                          | Purpose                              | Request / response notes                                                                                |
| ------- | ---------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `POST`  | `/admins`                                      | Create Admin account                 | Validated account DTO; role-scoped.                                                                     |
| `GET`   | `/admins`                                      | List Admins                          | Paginated/filterable; scoped.                                                                           |
| `GET`   | `/admins/:adminId`                             | Get Admin detail                     | Public UUID parameter.                                                                                  |
| `PATCH` | `/admins/:adminId`                             | Update Admin profile fields          | Validated DTO.                                                                                          |
| `PATCH` | `/admins/:adminId/status`                      | Change Admin account status          | Status DTO; access enforcement applies immediately.                                                     |
| `POST`  | `/members`                                     | Create Member account                | Validated account DTO.                                                                                  |
| `GET`   | `/members`                                     | List Members                         | Paginated/filterable; role/Team scoped.                                                                 |
| `GET`   | `/members/:memberId`                           | Get Member detail                    | Public UUID parameter.                                                                                  |
| `PATCH` | `/members/:memberId`                           | Update Member profile fields         | Validated DTO.                                                                                          |
| `PATCH` | `/members/:memberId/status`                    | Change Member account status         | Status DTO.                                                                                             |
| `POST`  | `/members/:memberId/transfer`                  | Transfer Member to another Team      | Ownership/scope validated by service.                                                                   |
| `POST`  | `/teams`                                       | Create Team                          | Team DTO with Admin ownership.                                                                          |
| `GET`   | `/teams`                                       | List Teams                           | Paginated/filterable; scoped.                                                                           |
| `GET`   | `/teams/directory`                             | Scoped Team directory for UI pickers | Used by Teams workspace pagination/filtering.                                                           |
| `GET`   | `/teams/:teamId`                               | Get Team detail                      | Public UUID parameter.                                                                                  |
| `PATCH` | `/teams/:teamId`                               | Update Team                          | Validated DTO.                                                                                          |
| `POST`  | `/teams/:teamId/reassign-admin`                | Reassign Team Admin                  | Ownership rules enforced.                                                                               |
| `POST`  | `/teams/:teamId/members`                       | Assign Member to Team                | Membership validation and Team scope update.                                                            |
| `POST`  | `/admin-promotion-requests`                    | Request Member-to-Admin promotion    | Active `MEMBER`; required `reason` (1-2000), one pending request per requester, no withdrawal endpoint. |
| `GET`   | `/admin-promotion-requests/me`                 | Read own promotion request status    | Any active role; returns own eligibility/history only.                                                  |
| `GET`   | `/admin-promotion-requests`                    | List promotion requests              | `SUPER_ADMIN` only; paginated/filterable by status/query.                                               |
| `GET`   | `/admin-promotion-requests/:requestId`         | Get promotion request detail         | `SUPER_ADMIN` only; public UUID parameter.                                                              |
| `POST`  | `/admin-promotion-requests/:requestId/approve` | Approve promotion                    | `SUPER_ADMIN` only; optional `note` (�2000); atomic role change, blocker checks, TeamMember cleanup.    |
| `POST`  | `/admin-promotion-requests/:requestId/reject`  | Reject promotion                     | `SUPER_ADMIN` only; optional `reason` (�2000); role and Team membership unchanged.                      |

### Tasks, Recurrence & Attachments

| Method   | Route                                         | Purpose                                   | Request / response notes                                                                                                                                                                                                                                                                                                                                                                                        |
| -------- | --------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/tasks`                                      | Create Task                               | `CreateTaskDto`: `title` (1–180), optional `description` (≤5000), `remarks` (≤2000), `priority`, `dueAt`, `scope`, `teamId`, `categoryId`, `responsibleUserId`, `completionMode`, `allowSelfClaim`, `assignmentStrategy` (`DIRECT_ASSIGN`/`OPEN_CLAIM`), `recurrence` (`frequency`, optional `reminderLeadMinutes` 0–10080), `distribution` (`notifyAll: true`, optional `scheduledAt`, `leadMinutes` 0–10080). |
| `GET`    | `/tasks`                                      | List globally visible Task metadata       | Filters/sorting/pagination; mutation/artifact scope remains independently enforced.                                                                                                                                                                                                                                                                                                                             |
| `GET`    | `/tasks/:taskId`                              | Get Task detail                           | Public UUID parameter.                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET`    | `/tasks/:taskId/history`                      | Read Task status history                  | Lifecycle audit events.                                                                                                                                                                                                                                                                                                                                                                                         |
| `PATCH`  | `/tasks/:taskId`                              | Update permitted Task fields              | Validated `UpdateTaskDto`; lifecycle/distribution locks apply. A creator Super Admin may edit their own `IN_PROGRESS` Task; meaningful changes notify the active Responsible User once.                                                                                                                                                                                                                         |
| `POST`   | `/tasks/:taskId/cancel`                       | Cancel eligible unstarted Task            | `CancelTaskDto`: optional `note` (max 1000); `PENDING` or unstarted `ASSIGNED` only, no Submission history; cancels pending reminders/distributions and notifies responsible.                                                                                                                                                                                                                                   |
| `POST`   | `/tasks/:taskId/draft`                        | Withdraw own eligible Task to Draft       | Creator `SUPER_ADMIN`; `PENDING` or unstarted `ASSIGNED`, no submissions/KPI/recurrence/bulk/distribution. Withdraws active assignment, cancels pending reminders, preserves history and hides Draft from Admin/Member views.                                                                                                                                                                                   |
| `POST`   | `/tasks/:taskId/publish`                      | Publish Draft back to Pending             | `SUPER_ADMIN`; no active assignment; keeps self-claim disabled and records history/Activity.                                                                                                                                                                                                                                                                                                                    |
| `DELETE` | `/tasks/:taskId`                              | Permanently delete eligible own Draft     | Creator `SUPER_ADMIN`; rejects submissions, attachments, KPI/recurrence/bulk/distribution/sent-delivery dependencies. Writes immutable `TaskDeletionAudit`, appends `TASK_DELETED` Activity and detaches Task notification targets.                                                                                                                                                                             |
| `GET`    | `/tasks/categories`                           | List Task categories                      | `SUPER_ADMIN`/`ADMIN`; ordered active/inactive categories for create/edit pickers.                                                                                                                                                                                                                                                                                                                              |
| `POST`   | `/tasks/:taskId/assignments`                  | Assign/reassign Responsible User          | `AssignTaskDto`: `responsibleUserId`, optional `note` (≤1000). Eligibility and workload validated; Super Admin may publish a Draft directly to `ASSIGNED` through this workflow.                                                                                                                                                                                                                                |
| `PATCH`  | `/tasks/:taskId/self-claim`                   | Toggle opt-in self-claim                  | `UpdateTaskSelfClaimDto`: `{ enabled: boolean }`; Owner/Super Admin authority; pending/unassigned/non-recurring only.                                                                                                                                                                                                                                                                                           |
| `POST`   | `/tasks/:taskId/claim`                        | Claim eligible unassigned Task            | Member/eligible Admin rules; one-time, non-recurring, unassigned only.                                                                                                                                                                                                                                                                                                                                          |
| `POST`   | `/tasks/:taskId/release`                      | Release personally claimed unstarted work | Responsible user, `ASSIGNED`, non-recurring, explicit scope, self-claim provenance.                                                                                                                                                                                                                                                                                                                             |
| `POST`   | `/tasks/:taskId/start`                        | Start assigned work                       | Current Responsible User only; `ASSIGNED` state.                                                                                                                                                                                                                                                                                                                                                                |
| `POST`   | `/tasks/:taskId/complete`                     | Complete DIRECT Task                      | `CompleteTaskDto`: optional `completionNote` (≤2000). Responsible User or permitted administrative override.                                                                                                                                                                                                                                                                                                    |
| `PATCH`  | `/tasks/:taskId/distribution`                 | Reschedule pending GLOBAL distribution    | `RescheduleTaskDistributionDto`: `{ scheduledAt: Date }`; Super Admin controlled.                                                                                                                                                                                                                                                                                                                               |
| `POST`   | `/tasks/:taskId/distribution/cancel`          | Cancel pending GLOBAL distribution        | Super Admin controlled.                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET`    | `/task-recurrences/:recurrenceId`             | Read recurring series                     | Public UUID parameter.                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET`    | `/task-recurrences/:recurrenceId/occurrences` | List series occurrences                   | Paginated occurrence list.                                                                                                                                                                                                                                                                                                                                                                                      |
| `PATCH`  | `/task-recurrences/:recurrenceId`             | Update future series defaults             | Future-only changes; does not rewrite past occurrences. `reminderLeadMinutes: null` disables future reminders and cancels pending occurrence reminders; omitted keeps legacy default on creation.                                                                                                                                                                                                               |
| `GET`    | `/tasks/bulk/recipients`                      | Preview eligible bulk recipients          | Query DTO for bulk creation preview, including `recipientMode` and comma-separated `recipientIds`.                                                                                                                                                                                                                                                                                                              |
| `GET`    | `/tasks/bulk/recipient-options`               | Search eligible selected recipients       | `SUPER_ADMIN`/`ADMIN`; authorized bounded directory search by scope/Team and optional `q`.                                                                                                                                                                                                                                                                                                                      |
| `POST`   | `/tasks/bulk`                                 | Create bulk Tasks                         | `CreateBulkTaskDto`; `recipientMode` (`EVERYONE`/`TEAM_MEMBERS_ONLY`/`TEAM_ADMINS_ONLY`/`SELECTED_INDIVIDUALS`), optional `recipientUserIds` for selected mode, optional creator-scoped `idempotencyKey` replay; scope/recipient validation inside creation transaction.                                                                                                                                        |
| `POST`   | `/tasks/:taskId/attachments`                  | Upload Task reference attachment          | `multipart/form-data`; type/OOXML validation, lifecycle/uploader/distribution rules, attachment limits.                                                                                                                                                                                                                                                                                                         |
| `GET`    | `/tasks/:taskId/attachments`                  | List Task attachments                     | Scoped metadata list.                                                                                                                                                                                                                                                                                                                                                                                           |
| `DELETE` | `/tasks/:taskId/attachments/:attachmentId`    | Delete eligible Task attachment           | Uploader/role/lifecycle/distribution rules apply.                                                                                                                                                                                                                                                                                                                                                               |

### Submissions, Reviews & Files

| Method   | Route                                            | Purpose                             | Request / response notes                                                                                                                                                            |
| -------- | ------------------------------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/tasks/:taskId/submissions`                     | Submit or resubmit work             | `CreateSubmissionDto`: `submissionText` (non-empty trimmed string). Creates immutable version; responsible user and `REVIEW_REQUIRED` rules.                                        |
| `GET`    | `/tasks/:taskId/submissions`                     | List Task submissions               | Ordered submission history.                                                                                                                                                         |
| `GET`    | `/submissions/:submissionId`                     | Get submission detail               | Public UUID parameter.                                                                                                                                                              |
| `PATCH`  | `/submissions/:submissionId`                     | Edit permitted submission text      | `UpdateSubmissionDto`: `submissionText` (1-12000), optional `expectedRevision`; author-only latest/deadline/workflow rules apply; stale edit returns `409 CONCURRENT_MODIFICATION`. |
| `GET`    | `/submissions/:submissionId/revisions`           | List submission text revisions      | Authorized readers; returns immutable revision snapshots (revision 0 is initial/deterministic backfill).                                                                            |
| `POST`   | `/submissions/:submissionId/reviews`             | Review submission                   | `CreateReviewDto`: `action` (`APPROVE`/`REQUEST_REVISION`), optional `feedback` (required for `REQUEST_REVISION` when applicable). Creates review/status history.                   |
| `GET`    | `/reviews/pending`                               | List authorized pending reviews     | `SUPER_ADMIN`/`ADMIN`; up to 100 latest unreviewed `SUBMITTED`/`RESUBMITTED` Submissions in live review authority.                                                                  |
| `GET`    | `/submissions/:submissionId/attachments`         | List submission evidence            | Scoped metadata list.                                                                                                                                                               |
| `POST`   | `/submissions/:submissionId/attachments`         | Upload submission evidence          | `multipart/form-data`; author-only editable-window policy, limits, and validation.                                                                                                  |
| `DELETE` | `/submissions/:submissionId/attachments/:fileId` | Delete eligible submission evidence | Author-only editable-window policy applies.                                                                                                                                         |
| `GET`    | `/files/capabilities`                            | Read file storage capabilities      | Returns `enabled`, `maxFiles`, `maxFileSizeBytes`, `allowedMimeTypes`; never exposes provider credentials.                                                                          |
| `GET`    | `/files/:fileId/download`                        | Proxied authorized file download    | Binary stream; storage credentials stay server-side.                                                                                                                                |

### Todos

| Method   | Route                     | Purpose                             | Request / response notes                                                                                                                                     |
| -------- | ------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST`   | `/todos`                  | Create private Todo                 | Active `SUPER_ADMIN`/`ADMIN`. `CreateTodoDto`: `title`, optional `description`, `priority`, `category`, `dueDate`, `tags`. Distributed create limit: 30/min. |
| `GET`    | `/todos`                  | List own Todos with filters/sorting | Owner-private; paginated.                                                                                                                                    |
| `GET`    | `/todos/summary`          | Own Todo summary counts             | Owner-private aggregate.                                                                                                                                     |
| `GET`    | `/todos/:todoId`          | Get own Todo detail                 | Public UUID parameter; owner-private.                                                                                                                        |
| `PATCH`  | `/todos/:todoId`          | Update own Todo                     | Validated `UpdateTodoDto`.                                                                                                                                   |
| `POST`   | `/todos/:todoId/complete` | Idempotently complete own Todo      | Owner-private.                                                                                                                                               |
| `POST`   | `/todos/:todoId/reopen`   | Idempotently reopen own Todo        | Owner-private.                                                                                                                                               |
| `DELETE` | `/todos/completed`        | Clear own completed Todos           | Owner-private; distributed limit 5/min.                                                                                                                      |
| `DELETE` | `/todos/:todoId`          | Delete own Todo                     | Owner-private; distributed limit 30/min.                                                                                                                     |

### Operix Connect

| Method   | Route                                                                  | Purpose                             | Request / response notes                                                                                                                                              |
| -------- | ---------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/connect/search`                                                      | Authorized message full-text search | Query: `q`, `conversationId`, `senderId`, `from`, `to`, `sort` (`relevance`/`newest`/`oldest`), `page`, `limit` (max 50). Authorization applied in SQL.               |
| `GET`    | `/connect/recipients`                                                  | Eligible direct-message recipients  | Scoped directory with optional query.                                                                                                                                 |
| `POST`   | `/connect/conversations/direct`                                        | Open/create direct conversation     | `CreateDirectConversationDto`; recipient validated server-side.                                                                                                       |
| `GET`    | `/connect/conversations`                                               | List viewer conversations           | Paginated; participant/Team access enforced.                                                                                                                          |
| `GET`    | `/connect/conversations/:conversationId`                               | Get conversation detail             | Privacy-safe not-found when inaccessible.                                                                                                                             |
| `GET`    | `/connect/conversations/:conversationId/messages`                      | Paginated message history           | Sequence cursor query (`ListMessagesQueryDto`); public UUIDs + decimal sequence strings.                                                                              |
| `POST`   | `/connect/conversations/:conversationId/messages`                      | Send message                        | `SendMessageDto`: `body`, required `clientMessageId` idempotency key. DM notification written in same transaction.                                                    |
| `POST`   | `/connect/conversations/:conversationId/read`                          | Advance read position               | `MarkReadDto`; viewer-specific read state.                                                                                                                            |
| `POST`   | `/connect/conversations/:conversationId/summary`                       | Advisory AI conversation summary    | `SummarizeConversationDto`: `range` (`LAST_50` default, `UNREAD`, `TODAY`, `CUSTOM`), optional `from`/`to` required for `CUSTOM` with timezone offset. Not persisted. |
| `POST`   | `/connect/conversations/:conversationId/messages/:messageId/reactions` | Add/toggle reaction                 | `AddReactionDto`; post-commit `reaction:changed` event.                                                                                                               |
| `DELETE` | `/connect/conversations/:conversationId/messages/:messageId/reactions` | Remove reaction                     | Post-commit `reaction:changed` event.                                                                                                                                 |
| `GET`    | `/connect/presence`                                                    | Read presence state                 | Per-process presence in V1.                                                                                                                                           |
| `PATCH`  | `/connect/presence`                                                    | Update presence/activity            | `UpdatePresenceDto`; heartbeat support.                                                                                                                               |
| `GET`    | `/connect/channels`                                                    | List channels in scope              | `ListChannelQueryDto`; visibility/Team rules.                                                                                                                         |
| `POST`   | `/connect/channels`                                                    | Create channel                      | `CreateChannelDto`; Team/visibility validation.                                                                                                                       |
| `GET`    | `/connect/channels/:conversationId`                                    | Get channel detail                  | Participant/Team gate.                                                                                                                                                |
| `PATCH`  | `/connect/channels/:conversationId`                                    | Update channel metadata             | `UpdateChannelDto`; owner/admin permissions.                                                                                                                          |
| `POST`   | `/connect/channels/:conversationId/join`                               | Join eligible channel               | Team eligibility enforced.                                                                                                                                            |
| `POST`   | `/connect/channels/:conversationId/participants`                       | Add participant(s)                  | `AddChannelParticipantDto`; permission and Team eligibility enforced.                                                                                                 |
| `DELETE` | `/connect/channels/:conversationId/participants/:userId`               | Remove participant                  | Permission rules apply.                                                                                                                                               |
| `POST`   | `/connect/channels/:conversationId/leave`                              | Leave channel                       | Participant state update.                                                                                                                                             |
| `POST`   | `/connect/channels/:conversationId/transfer-ownership`                 | Transfer channel ownership          | `TransferChannelOwnershipDto`; validated ownership rules.                                                                                                             |

**Socket.IO namespace `/connect`:** authenticates the Better Auth session cookie during handshake, requires `ACTIVE` account, and enforces the `FRONTEND_URL` Origin allowlist. Client events: `connect:subscribe`, `connect:unsubscribe`, `message:send`, `message:read`, `typing:start`, `typing:stop`, `presence:heartbeat`, `presence:activity`. Server events: `connect:ready`, `message:created`, `read:updated`, `reaction:changed`, `typing:changed`, `presence:changed`, `conversation:updated`, `notification:created`. Publishing occurs only after commit; delivery is best-effort and **single-instance only** in V1.

### AI & Open Ops

| Method   | Route                                               | Purpose                                        | Request / response notes                                                                                               |
| -------- | --------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/assistant/ask`                                    | Stateless Ask Operix question                  | Existing contract preserved; all active roles; planner → authorized read → validated answer; persists nothing.         |
| `POST`   | `/assistant/conversations`                          | Create owner-private Open Ops conversation     | `CreateAssistantConversationDto`: optional `title` (1–80, default `New conversation`).                                 |
| `GET`    | `/assistant/conversations`                          | List own conversations                         | Paginated; owner-private.                                                                                              |
| `GET`    | `/assistant/conversations/:conversationId`          | Read one own conversation                      | Cross-user access returns privacy-safe not-found.                                                                      |
| `PATCH`  | `/assistant/conversations/:conversationId`          | Rename own conversation                        | `RenameAssistantConversationDto`: `title` (1–80).                                                                      |
| `DELETE` | `/assistant/conversations/:conversationId`          | Delete own conversation                        | `DeleteAssistantConversationQueryDto` requires query `confirm=true`; cascades messages.                                |
| `GET`    | `/assistant/conversations/:conversationId/messages` | Paginated chronological message history        | Owner-private.                                                                                                         |
| `POST`   | `/assistant/conversations/:conversationId/messages` | Send message and persist validated answer pair | `SendAssistantMessageDto`: `content` only (3–1000 chars); per-user throttle 10/min. Provider failures persist nothing. |
| `POST`   | `/tasks/ai/draft`                                   | AI-assisted Task draft                         | `GenerateTaskAiDraftDto`: `prompt` (10–4000 chars); server-owned model/provider settings.                              |
| `POST`   | `/tasks/:taskId/ai-assignment-recommendations`      | Advisory assignment recommendations            | Scoped task context; eligibility revalidated on submit.                                                                |
| `POST`   | `/submissions/:submissionId/ai-review`              | Advisory AI review analysis                    | Read-only analysis of authorized submission content.                                                                   |
| `POST`   | `/dashboard/ai-brief`                               | Advisory operations brief                      | Role-scoped analytics context; validated output.                                                                       |

### Activity & Notifications

| Method  | Route                                 | Purpose                         | Request / response notes                                                 |
| ------- | ------------------------------------- | ------------------------------- | ------------------------------------------------------------------------ |
| `GET`   | `/activities`                         | Scoped Activity feed            | `ListActivityQueryDto`; filters for action/entity/actor/date; paginated. |
| `GET`   | `/notifications`                      | Notification inbox              | `ListNotificationQueryDto`; read/type filters; paginated.                |
| `GET`   | `/notifications/unread-count`         | Unread notification count       | Separate from Connect unread message counters.                           |
| `PATCH` | `/notifications/read-all`             | Mark all own notifications read | Owner-scoped.                                                            |
| `PATCH` | `/notifications/:notificationId/read` | Mark one notification read      | Owner-scoped; public UUID parameter.                                     |

### Performance, Dashboard & KPI

| Method | Route                                | Purpose                                 | Request / response notes                                                                                                  |
| ------ | ------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/performance/members`               | Member performance list                 | `ListMemberPerformanceQueryDto`; role/Team scoped.                                                                        |
| `GET`  | `/performance/members/:memberId`     | Single Member performance               | Public UUID parameter.                                                                                                    |
| `GET`  | `/performance/teams/:teamId`         | Team performance metrics                | Public UUID parameter.                                                                                                    |
| `GET`  | `/performance/teams/:teamId/members` | Team member performance breakdown       | Scoped response.                                                                                                          |
| `GET`  | `/dashboard/overview`                | Role-aware dashboard overview           | Complete role-scoped status counts, overdue, and context.                                                                 |
| `GET`  | `/dashboard/workload`                | Team/Member workload analytics          | `DashboardWorkloadQueryDto`; derived from database.                                                                       |
| `GET`  | `/dashboard/kpi-comparison`          | KPI comparison data                     | Scoped analytics.                                                                                                         |
| `GET`  | `/dashboard/trends`                  | UTC zero-filled completion trend        | `DashboardTrendQueryDto`; linear count series.                                                                            |
| `GET`  | `/dashboard/top-contributors`        | Completed-task contributor ranking      | Server-ordered ranking.                                                                                                   |
| `GET`  | `/kpi/workspace`                     | Objectives, targets, monthly attainment | `ReadKpiWorkspaceDto`: optional `period` (`YYYY-MM`), `teamId` (UUID).                                                    |
| `POST` | `/kpi/objectives`                    | Create task-backed objective            | `CreateKpiObjectiveDto`: `title` (1–120), optional `teamId`, `taskIds` (1–100 unique UUIDs).                              |
| `PUT`  | `/kpi/targets`                       | Set monthly task metric target          | `SetKpiTargetDto`: optional `teamId`, `period` (`YYYY-MM`), `metric` (`KpiTargetMetric`), numeric `target` (≤2 decimals). |

### Management Reports

| Method  | Route                       | Purpose                                | Request / response notes                                                                                                                                                                                                                                                            |
| ------- | --------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`  | `/reports`                  | Create draft report                    | `CreateManagementReportDto`: `teamId`, `title`, `periodStart`, `periodEnd`, optional narrative sections (`operationalSummary`, `completedWorkSummary`, `pendingWorkSummary`, `overdueWorkSummary`, `performanceSummary`, `keyIssues`, `actionsTaken`, `nextPeriodPlan`, `remarks`). |
| `GET`   | `/reports`                  | List scoped reports                    | `ListManagementReportQueryDto`; paginated/filterable.                                                                                                                                                                                                                               |
| `GET`   | `/reports/:reportId`        | Get report detail with versions/review | Public UUID parameter.                                                                                                                                                                                                                                                              |
| `PATCH` | `/reports/:reportId`        | Update draft/revision-required report  | `UpdateManagementReportDto`; editable states only.                                                                                                                                                                                                                                  |
| `POST`  | `/reports/:reportId/submit` | Submit immutable report version        | Creates version snapshot.                                                                                                                                                                                                                                                           |
| `POST`  | `/reports/:reportId/review` | Approve or request revision            | `ReviewManagementReportDto`; Super Admin controlled.                                                                                                                                                                                                                                |

### Documents

| Method | Route                                | Purpose                                     | Request / response notes                                                                                   |
| ------ | ------------------------------------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET`  | `/documents`                         | List scoped operational documents           | `ListDocumentsQueryDto`; role/Team scope; paginated.                                                       |
| `POST` | `/documents/:documentId/ai-analysis` | Advisory AI analysis of authorized document | Empty body; per-user throttle 4/min; provider sees extracted authorized text only; no broader file access. |

### Inventory V1

| Method  | Route                                          | Purpose                          | Request / response notes                                                                                                                                                    |
| ------- | ---------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`  | `/inventory/categories`                        | Create Inventory Category        | `CreateInventoryCategoryDto`; role-scoped.                                                                                                                                  |
| `GET`   | `/inventory/categories`                        | List Categories                  | Scoped list.                                                                                                                                                                |
| `GET`   | `/inventory/categories/:categoryId`            | Get Category detail              | Public UUID parameter.                                                                                                                                                      |
| `PATCH` | `/inventory/categories/:categoryId`            | Update Category                  | `UpdateInventoryCategoryDto`.                                                                                                                                               |
| `POST`  | `/inventory/items`                             | Create Team-scoped Item          | `CreateInventoryItemDto`: `teamId`, optional `categoryId`, `sku`, `name`, optional `description`, `openingQuantity` (≥0), `lowStockThreshold` (≥0 or null), `isReturnable`. |
| `GET`   | `/inventory/items`                             | List Items with stock state      | `InventoryItemQueryDto`; filters/pagination.                                                                                                                                |
| `GET`   | `/inventory/items/:itemId`                     | Get Item detail                  | Public UUID parameter.                                                                                                                                                      |
| `PATCH` | `/inventory/items/:itemId`                     | Update catalog fields            | `UpdateInventoryItemDto`; stock changes use stock endpoints.                                                                                                                |
| `POST`  | `/inventory/items/:itemId/assignments`         | Assign returnable Item to Member | `AssignInventoryDto`; returnable rules enforced.                                                                                                                            |
| `POST`  | `/inventory/items/:itemId/stock-in`            | Increase stock with ledger entry | `StockInDto`; audited movement.                                                                                                                                             |
| `POST`  | `/inventory/items/:itemId/stock-out`           | Consumable stock out             | `StockOutDto`; audited movement.                                                                                                                                            |
| `POST`  | `/inventory/items/:itemId/adjustments`         | Audited stock correction         | `InventoryAdjustmentDto`; reason/details recorded.                                                                                                                          |
| `GET`   | `/inventory/assignments`                       | List scoped assignments          | `InventoryAssignmentQueryDto`; paginated.                                                                                                                                   |
| `GET`   | `/inventory/assignments/:assignmentId`         | Get assignment detail            | Public UUID parameter.                                                                                                                                                      |
| `POST`  | `/inventory/assignments/:assignmentId/returns` | Partial/full return              | `ReturnInventoryDto`; transactional ledger update.                                                                                                                          |
| `GET`   | `/inventory/transactions`                      | Stock ledger history             | `InventoryTransactionQueryDto`; immutable movements.                                                                                                                        |
| `GET`   | `/inventory/summary`                           | Scoped inventory summary         | Aggregated stock/assignment counts.                                                                                                                                         |

### Excel Import & Export

| Method | Route                                    | Purpose                                 | Request / response notes                                                                                                                                                                                                                            |
| ------ | ---------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/imports/members/preview`               | Preview legacy Member workbook          | `SUPER_ADMIN`; `multipart/form-data`; preview + validation errors.                                                                                                                                                                                  |
| `POST` | `/imports/members`                       | Enrich existing Member designation data | `SUPER_ADMIN`; controlled import; validated workbook.                                                                                                                                                                                               |
| `POST` | `/imports/members/error-report`          | Generate Member import error workbook   | `SUPER_ADMIN`; returns XLSX error report.                                                                                                                                                                                                           |
| `POST` | `/imports/historical-tasks/preview`      | Preview historical Task workbook        | `SUPER_ADMIN`; reports warnings such as `HISTORICAL_TEAM_MEMBERSHIP_CONFLICT`.                                                                                                                                                                      |
| `POST` | `/imports/historical-tasks`              | Import terminal historical Tasks        | `SUPER_ADMIN` only; `ImportHistoricalTasksDto` accepts `acknowledgeCrossTeamHistory` only as literal boolean/string `true`/`false`. Missing/false acknowledgement with cross-Team warnings fails `409 IMPORT_EXECUTION_BLOCKED` and writes nothing. |
| `POST` | `/imports/historical-tasks/error-report` | Generate historical Task error workbook | `SUPER_ADMIN`; returns XLSX error report.                                                                                                                                                                                                           |
| `GET`  | `/exports/tasks`                         | Export authorized Tasks XLSX            | Formula-safe spreadsheet output; scoped filters.                                                                                                                                                                                                    |
| `GET`  | `/exports/performance/members`           | Export Member Performance XLSX          | `ExportMemberPerformanceQueryDto`; scoped.                                                                                                                                                                                                          |
| `GET`  | `/exports/performance/teams/:teamId`     | Export Team Performance XLSX            | Public UUID parameter.                                                                                                                                                                                                                              |
| `GET`  | `/exports/dashboard/workload`            | Export Dashboard Workload XLSX          | Role-scoped dataset.                                                                                                                                                                                                                                |
| `GET`  | `/exports/dashboard/trends`              | Export Dashboard Trends XLSX            | `ExportDashboardTrendQueryDto`; role-scoped.                                                                                                                                                                                                        |
| `GET`  | `/exports/management-reports`            | Export Management Reports XLSX          | `ExportManagementReportQueryDto`; scoped.                                                                                                                                                                                                           |

### Internal Automation

| Method | Route                                 | Purpose                                                                    | Request / response notes                                                                                                                                                    |
| ------ | ------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/internal/cron/task-automation`      | Task reminders, recurrence reconciliation, due GLOBAL distribution fan-out | `Authorization: Bearer <CRON_SECRET>`; `vercel.json` schedules `0 0 * * *` (daily cadence bounds reminder lead-time precision unless a more frequent scheduler invokes it). |
| `GET`  | `/internal/cron/registration-cleanup` | Clean up stale registration requests                                       | `Authorization: Bearer <CRON_SECRET>`; `vercel.json` schedules `15 0 * * *`.                                                                                                |

---

## Request & Response Contracts

### Success & pagination

- Resource endpoints return JSON objects using public UUIDs and only permitted fields.
- List endpoints use the shared pagination helper: `page` defaults to `1`, `limit` defaults to `20`, and `limit` is capped at `100` unless a module applies a stricter cap. Responses expose `meta: { page, limit, total, totalPages }` alongside `data` (some specialized search/list modules add their own documented metadata fields).
- File uploads use `multipart/form-data`; downloads and XLSX exports return binary streams.

### Error envelope

The global exception filter returns:

```json
{
  "success": false,
  "message": "Human-readable message",
  "code": "APP_ERROR_CODE",
  "details": null
}
```

- Validation errors map to `400 VALIDATION_ERROR` with field details.
- `429 RATE_LIMITED` responses include a positive `Retry-After` header and `details.retryAfter`.
- Multer upload errors map to `FILE_TOO_LARGE`, `TOO_MANY_FILES`, or `VALIDATION_ERROR`.
- Unexpected exceptions return a sanitized `500 INTERNAL_SERVER_ERROR`; logs redact connection strings and secrets.

Representative error codes include: `AUTH_REQUIRED`, `FORBIDDEN`, `ACCOUNT_INACTIVE`, `ACCOUNT_SUSPENDED`, `RESOURCE_NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`, `CONCURRENT_MODIFICATION`, `RATE_LIMITED`, file errors (`FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `TOO_MANY_FILES`, `ATTACHMENT_LIMIT_REACHED`, `FILE_STORAGE_UNAVAILABLE`), export errors, mail errors, AI errors (`AI_DISABLED`, `AI_TIMEOUT`, `AI_RATE_LIMITED`, `AI_PROVIDER_UNAVAILABLE`, `AI_GENERATION_FAILED`, `AI_RESPONSE_INVALID`), and document AI errors.

### Validation behavior

- `ValidationPipe` runs with `transform: true`, `whitelist: true`, and `forbidNonWhitelisted: true`.
- Unknown fields are rejected with `400`; DTOs are the authoritative request allowlists.
- `PublicIdentifierValidationPipe` validates public UUID route parameters.
- Profile updates allow only `name` and `designation`; role/status/email/team/password fields are rejected.

### Key verified DTO shapes

| Endpoint                                     | Request fields                                                                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /registration-requests`                | `name`, `email`                                                                                                                                                                                               |
| `POST /registration-requests/:id/approve`    | `role`, optional `employeeId`, `designation`, `teamId`                                                                                                                                                        |
| `POST /registration-requests/:id/reject`     | `reason`                                                                                                                                                                                                      |
| `POST /tasks`                                | `title`, optional `description`, `remarks`, `priority`, `dueAt`, `scope`, `teamId`, `categoryId`, `responsibleUserId`, `completionMode`, `allowSelfClaim`, `assignmentStrategy`, `recurrence`, `distribution` |
| `POST /tasks/:id/assignments`                | `responsibleUserId`, optional `note`                                                                                                                                                                          |
| `POST /tasks/:id/submissions`                | `submissionText`                                                                                                                                                                                              |
| `POST /submissions/:id/reviews`              | `action`, optional/conditional `feedback`                                                                                                                                                                     |
| `POST /todos`                                | `title`, optional `description`, `priority`, `category`, `dueDate`, `tags`                                                                                                                                    |
| `POST /connect/conversations/:id/messages`   | `body`, `clientMessageId`                                                                                                                                                                                     |
| `POST /assistant/conversations/:id/messages` | `content` only                                                                                                                                                                                                |
| `POST /inventory/items`                      | `teamId`, optional `categoryId`, `sku`, `name`, `description`, `openingQuantity`, `lowStockThreshold`, `isReturnable`                                                                                         |
| `POST /reports`                              | `teamId`, `title`, `periodStart`, `periodEnd`, optional narrative fields and `remarks`                                                                                                                        |
| `POST /kpi/objectives`                       | `title`, optional `teamId`, `taskIds`                                                                                                                                                                         |
| `PUT /kpi/targets`                           | optional `teamId`, `period`, `metric`, `target`                                                                                                                                                               |
| `POST /imports/historical-tasks`             | optional `acknowledgeCrossTeamHistory` (literal boolean)                                                                                                                                                      |

---

## Database Relationships & Migration Workflow

### Prisma schema organization

```text
prisma/
├── schema/
│   ├── schema.prisma          # generator + PostgreSQL datasource
│   ├── enums.prisma           # roles, statuses, task/report/inventory/chat/AI enums
│   ├── auth.prisma            # User, Session, Account, Verification
│   ├── organization.prisma    # Team, TeamMember
│   ├── registration.prisma    # RegistrationRequest, RegistrationThrottleBucket
│   ├── task.prisma            # Task, TaskAssignment, TaskRecurrence, TaskDistribution, TaskReminder, TaskStatusHistory, TaskBatch, TaskBatchRecurrenceRecipient, TaskCategory
│   ├── submission.prisma      # TaskSubmission, TaskSubmissionRevision, TaskReview
│   ├── file.prisma            # FileAsset, TaskAttachment, SubmissionAttachment
│   ├── management-report.prisma # ManagementReport, ManagementReportVersion, ManagementReportReview
│   ├── kpi.prisma             # KpiObjective, KpiObjectiveTask, KpiTarget
│   ├── inventory.prisma       # InventoryCategory, InventoryItem, InventoryTransaction, InventoryAssignment
│   ├── chat.prisma            # ChatConversation, ChatChannel, ChatParticipant, ChatMessage, ChatReaction, ChatReadPosition, ChatPresence
│   ├── assistant.prisma       # AssistantConversation, AssistantMessage
│   ├── notification.prisma    # Notification
│   ├── activity.prisma        # ActivityLog
│   └── todo.prisma            # TodoItem, ApiRateLimitBucket
└── migrations/                # Forward-only SQL migration history
```

### Core relationship map

```mermaid
erDiagram
  User ||--o{ Team : administers
  User ||--o| TeamMember : membership
  Team ||--o{ TeamMember : has
  User ||--o{ Task : creates
  Team ||--o{ Task : scopes
  Task ||--o{ TaskAssignment : assignments
  User ||--o{ TaskAssignment : responsible
  Task ||--o{ TaskSubmission : submissions
  TaskSubmission ||--o{ TaskReview : reviews
  Task ||--o{ TaskAttachment : attachments
  TaskSubmission ||--o{ SubmissionAttachment : evidence
  FileAsset ||--o{ TaskAttachment : file
  FileAsset ||--o{ SubmissionAttachment : file
  User ||--o{ ManagementReport : authors
  Team ||--o{ ManagementReport : receives
  ManagementReport ||--o{ ManagementReportVersion : versions
  ManagementReportVersion ||--o{ ManagementReportReview : reviews
  Team ||--o{ InventoryItem : owns
  InventoryItem ||--o{ InventoryTransaction : ledger
  InventoryItem ||--o{ InventoryAssignment : assignments
  User ||--o{ ChatParticipant : participates
  ChatConversation ||--o{ ChatMessage : contains
  ChatConversation ||--o| ChatChannel : channel_meta
  ChatMessage ||--o{ ChatReaction : reactions
  User ||--o{ AssistantConversation : owns
  AssistantConversation ||--o{ AssistantMessage : messages
  User ||--o{ Notification : receives
  User ||--o{ TodoItem : owns
  User ||--o{ RegistrationRequest : reviewed_by
  User ||--o{ AdminPromotionRequest : requests
  User ||--o{ TaskSubmissionRevision : authors
  TaskSubmission ||--o{ TaskSubmissionRevision : revisions
  TaskBatchRecurrence ||--o{ TaskBatchRecurrenceRecipient : selected
  Team ||--o{ KpiObjective : targets
  KpiObjective ||--o{ KpiObjectiveTask : includes
```

### Migration workflow

```bash
pnpm prisma:validate     # validate multi-file schema
pnpm prisma:generate     # generate typed client into generated/prisma (gitignored)
pnpm prisma:migrate      # development only: prisma migrate dev
pnpm prisma:deploy       # production: forward-only prisma migrate deploy
```

- `prisma.config.ts` points Prisma at `prisma/schema` and `prisma/migrations`.
- `pnpm build` runs `prisma generate && nest build`.
- **Never** run `pnpm prisma:migrate` (`migrate dev`) against a deployed/shared database; it may reset data.
- **Never** run destructive integration tests against a shared database (including a shared Neon branch); use a dedicated disposable `TEST_DATABASE_URL` with migrations applied.
- Add migrations deliberately; review locking, backfills, indexes, and rollback/forward path before applying to shared environments.

---

## Open Ops AI Architecture & Boundaries

AI is implemented through one provider-neutral stack:

```text
AiService → AiProvider → GeminiAiProvider
```

- `src/shared/ai/ai.service.ts` owns `AI_ENABLED`, provider name, timeout budget, request logging, and provider error mapping (`AI_DISABLED`, `AI_TIMEOUT`, `AI_RATE_LIMITED`, `AI_PROVIDER_UNAVAILABLE`, `AI_GENERATION_FAILED`).
- `GeminiAiProvider` is the only Gemini client; it uses `@google/genai`, structured JSON output/schema, per-request timeout, and disabled SDK retries.
- AI is disabled by default; enabling requires `AI_ENABLED=true`, `AI_PROVIDER=gemini`, `GEMINI_API_KEY`, and `GEMINI_MODEL`.
- Existing AI surfaces: Task Generate & Fill (`/tasks/ai/draft`), AI Operations Brief (`/dashboard/ai-brief`), AI Submission Review (`/submissions/:id/ai-review`), Document Intelligence (`/documents/:id/ai-analysis`), Task Assignment Recommendations (`/tasks/:id/ai-assignment-recommendations`), and stateless Ask Operix (`/assistant/ask`).

### Open Ops persistent conversations

- `POST/GET /assistant/conversations`, `GET/PATCH/DELETE /assistant/conversations/:id`, and `GET/POST /assistant/conversations/:id/messages`.
- All active roles may use Open Ops; ownership is derived from the session. Cross-user access returns privacy-safe `404 ASSISTANT_CONVERSATION_NOT_FOUND`.
- Each turn reuses the existing planner → authorized read → validated answer pipeline. Only a complete validated user/assistant pair is stored atomically; provider failures/timeouts/invalid output/AI-disabled requests store nothing.
- Multi-turn context is bounded to the latest **12 messages / 6,000 UTF-16 characters**, serialized as untrusted JSON inside a per-request nonce fence, and never crosses conversations.
- Open Ops is advisory and read-only: it never writes Tasks, Submissions, Reviews, Notifications, Activity, Inventory, Teams, Todos, Reports, or KPIs.
- Send is limited to **10 requests/60 seconds per authenticated user**; delete requires `?confirm=true` and cascades conversation messages.
- Logs contain safe operational fields only — no questions, answers, titles, conversation IDs, credentials, or raw provider diagnostics.

### Connect AI summaries & current boundaries

- `POST /connect/conversations/:id/summary` summarizes only a conversation the caller can already read; access is rechecked after generation.
- Ranges: `LAST_50` (default), `UNREAD`, `TODAY` (UTC day), `CUSTOM` (absolute ISO instants with explicit offset, inclusive, ≤31 days). Inputs are capped (200 messages / 20,000 characters; `LAST_50` at 50); responses report truncation limitations.
- Summaries are never persisted and never create Tasks, Notifications, Activity, message mutations, or realtime events. Limits: 5 requests/user/hour plus a 30-second in-process per-user/per-conversation cooldown.
- **Not implemented in V1:** AI streaming, organization-wide chat search, retention policies, saved summaries/history, shared summary caching, output-language selection, and automatic business actions. Provider data-handling approval remains a deployment prerequisite.

---

## Environment Variables

Backend configuration is validated at startup by `src/config/env.validation.ts`. Missing required variables, invalid URLs, short secrets, invalid booleans, or invalid IANA timezones fail fast before the server listens.

### Required at startup

| Variable                         | Purpose                                                    | Example                                        |
| -------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| `NODE_ENV`                       | Runtime mode (`development`, `test`, `production`)         | `development`                                  |
| `DATABASE_URL`                   | PostgreSQL connection string                               | `postgresql://user:pass@localhost:5432/operix` |
| `FRONTEND_URL`                   | Trusted CORS/WebSocket origin allowlist; comma-separated   | `http://localhost:3000`                        |
| `FRONTEND_APP_URL`               | Browser deep links and email URL                           | `http://localhost:3000`                        |
| `BETTER_AUTH_SECRET`             | Better Auth secret, at least 32 characters                 | `replace_with_32_plus_character_secret`        |
| `BETTER_AUTH_URL`                | Canonical backend auth URL                                 | `http://localhost:5000`                        |
| `REGISTRATION_RATE_LIMIT_SECRET` | Registration HMAC secret, at least 32 characters           | `replace_with_32_plus_character_secret`        |
| `CRON_SECRET`                    | Internal cron bearer secret, at least 32 characters        | `replace_with_32_plus_character_secret`        |
| `API_RATE_LIMIT_SECRET`          | Distributed rate-limit HMAC secret, at least 32 characters | `replace_with_32_plus_character_secret`        |
| `OPERIX_BUSINESS_TIMEZONE`       | Valid IANA timezone for recurrence business dates          | `Asia/Dhaka`                                   |

### Optional runtime configuration

| Variable                                                                       | Default / requirement                             | Purpose                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------- |
| `PORT`                                                                         | `5000`                                            | API server port                                       |
| `SWAGGER_ENABLED`                                                              | `true` outside production, `false` in production  | Enable Swagger UI at `/api/docs`                      |
| `THROTTLE_TTL_MS`                                                              | `60000`                                           | Global throttle window in ms                          |
| `THROTTLE_LIMIT`                                                               | `100`                                             | Requests per global throttle window                   |
| `SMTP_ENABLED`                                                                 | `false`                                           | Enable explicit SMTP delivery events                  |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM_EMAIL`          | Required when `SMTP_ENABLED=true`                 | SMTP delivery configuration                           |
| `SMTP_SECURE`                                                                  | `false`                                           | SMTP TLS mode                                         |
| `SMTP_FROM_NAME`                                                               | `Operix`                                          | Sender display name                                   |
| `FILE_STORAGE_ENABLED`                                                         | `false`                                           | Enable Cloudinary-backed file storage                 |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`         | Required when `FILE_STORAGE_ENABLED=true`         | Cloudinary credentials                                |
| `CLOUDINARY_FOLDER`                                                            | `operix`                                          | Cloudinary folder prefix                              |
| `AI_ENABLED`                                                                   | `false`                                           | Enable AI-backed endpoints                            |
| `AI_PROVIDER`                                                                  | Required when `AI_ENABLED=true`; must be `gemini` | AI provider identifier                                |
| `GEMINI_API_KEY`, `GEMINI_MODEL`                                               | Required when `AI_ENABLED=true`                   | Gemini credentials/model                              |
| `AI_TIMEOUT_MS`                                                                | `30000`                                           | AI request timeout budget in ms                       |
| `SEED_SUPER_ADMIN_EMAIL`, `SEED_SUPER_ADMIN_PASSWORD`, `SEED_SUPER_ADMIN_NAME` | Required by `pnpm seed:super-admin`               | Initial Super Admin seed                              |
| `TEST_DATABASE_URL`                                                            | Test-only                                         | Dedicated disposable integration test database        |
| `RUN_LIVE_AI_TESTS`                                                            | `false`                                           | Opt-in live provider smoke flag (`pnpm test:ai:live`) |

### Optional Connect real-time tunables

| Variable                                   | Default  | Purpose                                   |
| ------------------------------------------ | -------- | ----------------------------------------- |
| `CONNECT_PRESENCE_AWAY_AFTER_MS`           | `300000` | Presence away threshold                   |
| `CONNECT_PRESENCE_OFFLINE_GRACE_MS`        | `30000`  | Presence offline grace                    |
| `CONNECT_TYPING_TTL_MS`                    | `6000`   | Typing indicator TTL                      |
| `CONNECT_MAINTENANCE_INTERVAL_MS`          | `15000`  | Socket maintenance interval               |
| `CONNECT_SESSION_REVALIDATION_INTERVAL_MS` | `60000`  | Session revalidation interval             |
| `CONNECT_MAX_CONNECTIONS_PER_USER`         | `10`     | Max socket connections per user           |
| `CONNECT_MAX_SUBSCRIPTIONS_PER_SOCKET`     | `200`    | Max conversation subscriptions per socket |
| `CONNECT_MAX_HTTP_BUFFER_SIZE`             | `65536`  | Max Socket.IO HTTP buffer size            |
| `CONNECT_MESSAGE_RATE_LIMIT`               | `60`     | Socket message rate budget                |
| `CONNECT_TYPING_RATE_LIMIT`                | `120`    | Socket typing rate budget                 |
| `CONNECT_SUBSCRIBE_RATE_LIMIT`             | `120`    | Socket subscribe rate budget              |

> `.env.example` is the canonical variable contract and contains no real credentials. Never commit a filled `.env`.

---

## Installation & Local Setup

### Prerequisites

- **Node.js** `>= 22.12.0` (declared in `engines`)
- **pnpm** `10.28.0` (declared in `packageManager`; Corepack recommended)
- **PostgreSQL** `13+` (repository notes verified on PostgreSQL `18.1`)
- Optional: SMTP server, Cloudinary account, Gemini API key

### 1. Clone and install

```bash
git clone <backend-repository-url> Operix-Backend
cd Operix-Backend
pnpm install --frozen-lockfile
```

### 2. Configure environment

```bash
cp .env.example .env
# Windows PowerShell:
# Copy-Item .env.example .env
```

Fill at minimum the required variables listed in [Environment Variables](#environment-variables). Example local values:

```env
NODE_ENV=development
PORT=5000
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/operix
FRONTEND_URL=http://localhost:3000
FRONTEND_APP_URL=http://localhost:3000
BETTER_AUTH_SECRET=replace_with_a_secure_32_character_secret
BETTER_AUTH_URL=http://localhost:5000
REGISTRATION_RATE_LIMIT_SECRET=replace_with_32_plus_character_secret
API_RATE_LIMIT_SECRET=replace_with_32_plus_character_secret
CRON_SECRET=replace_with_32_plus_character_secret
OPERIX_BUSINESS_TIMEZONE=Asia/Dhaka
SWAGGER_ENABLED=true
```

### 3. Prepare PostgreSQL & Prisma

```bash
pnpm prisma:validate
pnpm prisma:generate
pnpm prisma:migrate       # development only: creates/applies dev migrations
```

Optional initial Super Admin seed:

```bash
pnpm seed:super-admin
```

`seed:super-admin` builds the app, requires `SEED_SUPER_ADMIN_EMAIL`, `SEED_SUPER_ADMIN_PASSWORD`, and `SEED_SUPER_ADMIN_NAME`, and refuses to modify an existing user automatically if a Super Admin already exists or the email conflicts.

### 4. Start the API

```bash
pnpm dev
```

### Local API URLs

```text
API base     http://localhost:5000/api/v1
Health       http://localhost:5000/api/v1/health
Swagger UI   http://localhost:5000/api/docs   (when SWAGGER_ENABLED=true)
```

### 5. Run the frontend

In the sibling `Operix-Frontend` repository:

```bash
pnpm install --frozen-lockfile
# .env.local: NEXT_PUBLIC_API_BASE_URL=http://localhost:5000/api/v1
pnpm dev
```

### Production build & start

```bash
pnpm prisma:deploy        # forward-only production migrations
pnpm build                # prisma generate + nest build → dist/
pnpm start:prod           # node dist/src/main.js
```

> The Prisma CLI is a devDependency, so the build/release stage must install dev dependencies. Never use `pnpm prisma:migrate` outside development. The example URLs are local/placeholder values; no production deployment URL is configured in this repository.

---

## Testing

| Suite                  | Command                                    | Requirements                                                                                           |
| ---------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Unit tests             | `pnpm test:unit`                           | No database required                                                                                   |
| Integration tests      | `pnpm test:integration`                    | Dedicated disposable PostgreSQL via `TEST_DATABASE_URL`, migrations applied, required app env vars set |
| Live AI smoke (opt-in) | `RUN_LIVE_AI_TESTS=true pnpm test:ai:live` | Compiled build, `AI_ENABLED=true`, `GEMINI_API_KEY`, `GEMINI_MODEL`; makes real provider calls         |
| Full verify pipeline   | `pnpm verify`                              | Runs Prisma generate/validate, typecheck, lint, format check, unit tests, integration tests, and build |

Test layout:

```text
tests/
├── unit/             # Unit suites by module and shared infrastructure
├── integration/      # HTTP/integration suites by module
├── runners/          # Jest unit/integration configs
├── support/          # Test app/server, auth, fixtures, database helpers
└── live/             # Opt-in AI live smoke script
```

- Integration tests write and delete real rows. Use only an isolated disposable database and never point `TEST_DATABASE_URL` at a shared, staging, development, or production database (including a shared Neon branch).
- Deterministic fixtures and exact cleanup are required; authorization isolation tests are mandatory for protected behavior.
- No CI workflow files are present in this repository; the scripts above are the local/CI quality gates.

---

## Error Handling & Operational Troubleshooting

### Error behavior

- `AppException` produces consistent `{ success: false, message, code, details }` responses.
- The global filter maps Multer errors and HTTP exceptions, adds `Retry-After` for `429`, logs unexpected exceptions with redacted secrets/connection strings, and returns sanitized `500` responses.
- Frontend API errors are normalized into `OperixApiError` with status/code/message/details.

### Common troubleshooting

| Symptom                                                    | Likely cause & resolution                                                                                                                                                    |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server exits during startup                                | Environment validation failed. Check exact variable names, 32+ character secrets, valid URLs, valid `OPERIX_BUSINESS_TIMEZONE`, and valid boolean values (`true`/`false`).   |
| Prisma client missing / cannot import `generated/prisma`   | Run `pnpm prisma:generate` (or `pnpm build`, which generates it). `generated/prisma/` is gitignored.                                                                         |
| Database connection or migration errors                    | Verify PostgreSQL is reachable, `DATABASE_URL` is correct, and migrations are applied with `pnpm prisma:deploy` (production) or `pnpm prisma:migrate` (development).         |
| `401 AUTH_REQUIRED`                                        | Missing/expired Better Auth cookie. Check frontend `credentials: "include"`, `BETTER_AUTH_URL`, `FRONTEND_URL`, and cookie/origin configuration.                             |
| `403 ACCOUNT_INACTIVE` / `ACCOUNT_SUSPENDED` / `FORBIDDEN` | Account status is not `ACTIVE` or the role/Team scope does not permit the operation. Verify `/viewer/me` and current Team relationship.                                      |
| `404 RESOURCE_NOT_FOUND` / privacy-safe 404                | Resource does not exist in the caller's authorized scope, or public UUID is invalid/unmapped. This is intentional for cross-Team/private resources.                          |
| `429 RATE_LIMITED`                                         | Check `Retry-After` header. Review `THROTTLE_TTL_MS`, `THROTTLE_LIMIT`, per-user AI/Connect limits, and Todo distributed limits.                                             |
| `503 AI_DISABLED` or AI provider errors                    | Set `AI_ENABLED=true`, `AI_PROVIDER=gemini`, `GEMINI_API_KEY`, `GEMINI_MODEL`; check timeout budget and provider availability.                                               |
| `FILE_STORAGE_UNAVAILABLE`                                 | Set `FILE_STORAGE_ENABLED=true` and provide valid Cloudinary credentials; verify upload limits and file validation.                                                          |
| Swagger UI returns 404                                     | Enable `SWAGGER_ENABLED=true`; default is disabled in production.                                                                                                            |
| Connect realtime fails to connect                          | Check session cookie during handshake, `FRONTEND_URL` Origin allowlist, active account status, same server/namespace `/connect`, and single-instance deployment constraints. |
| Integration tests fail before running                      | Provide `TEST_DATABASE_URL`, apply migrations to that isolated database, and set the required environment variables used by full-app test bootstraps.                        |
| SMTP emails not delivered                                  | Set `SMTP_ENABLED=true` and all required SMTP fields; mail delivery is explicit best effort and does not corrupt already-committed business transactions.                    |

---

## Security, Configuration & Deployment

### Security controls

- **HTTP hardening:** Helmet, CORS origin allowlist from `FRONTEND_URL`, global validation pipe, global exception filter.
- **Authentication:** Better Auth session cookies; public self-signup disabled; registration approval + setup flow.
- **Authorization:** viewer context, account status, role guards, Team scope, ownership checks, privacy-safe not-found behavior.
- **Identifiers:** public UUID contract; private database IDs never exposed as API identifiers.
- **Rate limiting:** global throttler, per-user throttler for expensive AI/Connect actions, PostgreSQL-backed distributed Todo limits, HMAC public registration limits.
- **Files:** MIME/OOXML validation, upload limits, lifecycle/uploader rules, storage abstraction, proxied downloads.
- **Spreadsheets:** controlled imports, conflict acknowledgement, formula-safe XLSX output.
- **AI:** feature flag, provider-neutral service, timeout/error mapping, strict schema validation, nonce-fenced untrusted context, read-only behavior, no secret/prompt logging.
- **Logging:** unexpected errors redact PostgreSQL URLs, `DATABASE_URL`, passwords, secrets, tokens, authorization/cookies, and API keys.

### Configuration & deployment considerations

- **No deployment URL is configured** in this repository. Treat all example URLs as local/placeholder values until a real environment is provisioned.
- **Build order:** install dev dependencies → `prisma generate` (included in `pnpm build`) → `prisma deploy` → `nest build` → `pnpm start:prod`.
- **Frontend alignment:** frontend `NEXT_PUBLIC_API_BASE_URL` is a build-time variable; backend `FRONTEND_URL` and `FRONTEND_APP_URL` must match deployed origins, including WebSocket origin allowlisting.
- **Cron:** `vercel.json` defines schedules for `/api/v1/internal/cron/task-automation` and `/api/v1/internal/cron/registration-cleanup`; adapt to your scheduler if not using Vercel Cron and protect with `CRON_SECRET`.
- **Real-time limitation:** Connect Socket.IO is **single-instance only** in V1. It requires a long-lived Node process; multi-instance fan-out would require an approved shared adapter/bus and is not included.
- **Feature flags:** SMTP, Cloudinary file storage, and AI are disabled by default and fail safely when unconfigured.
- **Migrations:** production uses `prisma:deploy` only (forward-only, no reset); always back up and review migration risk before shared-environment deployment. TASK-WORKFLOW-F1 adds four additive migrations (`20261221090000` through `20261221090300`): submission edit revisions with legacy revision-0 backfill, nullable recurrence reminder default, bulk recipient targeting/idempotency, and admin promotion requests. No default is dropped from existing data and no existing row is deleted.
- **Delivery cadence and optional channels:** task reminders/recurrence automation is scheduled daily by `vercel.json` (`0 0 * * *`), so reminder precision is bounded by that cadence unless an external scheduler calls `/internal/cron/task-automation` more frequently. In-app notifications are the required delivery contract; SMTP remains best effort and file uploads require `FILE_STORAGE_ENABLED=true` with valid Cloudinary credentials. Promotion requests emit in-app notifications only.

---

## Available Scripts

| Command                 | Purpose                                                                           |
| ----------------------- | --------------------------------------------------------------------------------- |
| `pnpm dev`              | Start NestJS in watch mode                                                        |
| `pnpm start`            | Start NestJS                                                                      |
| `pnpm start:debug`      | Start with debugger + watch                                                       |
| `pnpm build`            | `prisma generate && nest build` → `dist/`                                         |
| `pnpm start:prod`       | Run compiled production build (`node dist/src/main.js`)                           |
| `pnpm typecheck`        | `tsc --noEmit`                                                                    |
| `pnpm lint`             | ESLint over `src` and `tests`                                                     |
| `pnpm lint:fix`         | Auto-fix lint issues                                                              |
| `pnpm format`           | Prettier write for source, tests, root JSON/Markdown                              |
| `pnpm format:check`     | Prettier check                                                                    |
| `pnpm prisma:validate`  | Validate multi-file Prisma schema                                                 |
| `pnpm prisma:generate`  | Generate Prisma client                                                            |
| `pnpm prisma:migrate`   | Development migration (`prisma migrate dev`)                                      |
| `pnpm prisma:deploy`    | Production migration (`prisma migrate deploy`)                                    |
| `pnpm seed:super-admin` | Build and seed initial Super Admin                                                |
| `pnpm test`             | Alias for `pnpm test:unit`                                                        |
| `pnpm test:unit`        | Jest unit suite                                                                   |
| `pnpm test:integration` | Jest integration suite with `TEST_DATABASE_URL`                                   |
| `pnpm test:watch`       | Jest watch mode                                                                   |
| `pnpm test:cov`         | Jest coverage run                                                                 |
| `pnpm test:ai:live`     | Build and run opt-in live AI smoke                                                |
| `pnpm verify`           | Prisma generate/validate, typecheck, lint, format check, unit, integration, build |

### Recommended backend quality gate

```bash
pnpm prisma:validate
pnpm prisma:generate
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
pnpm test:unit
git diff --check
```

Run `pnpm test:integration` only against an isolated disposable test database.

---

## Repository Structure

```text
Operix-Backend/
├── prisma/
│   ├── schema/                  # Multi-file Prisma schema by domain
│   ├── migrations/              # Forward-only migration history
│   └── seed-super-admin.ts      # Initial Super Admin seed script
├── resource/                    # Tracked PRD, handoffs, contracts, Excel mappings, Postman collections
├── src/
│   ├── config/                  # Environment validation + resolved configuration
│   ├── database/                # Prisma module/service
│   ├── modules/
│   │   ├── activity/ assistant/ auth/ connect/ dashboard/ document/
│   │   ├── export/ file/ health/ import/ inventory/ kpi/
│   │   ├── management-report/ notification/ performance/ profile/
│   │   ├── registration/ submission/ task/ team/ todo/ user-management/
│   ├── shared/
│   │   ├── activity/ ai/ auth/ database/ document-text/ errors/
│   │   ├── file-storage/ filters/ identity/ mail/ notification/
│   │   ├── pagination/ rate-limit/ realtime/ spreadsheet/ time/
│   ├── app.module.ts            # Root Nest module + global throttler
│   ├── app.setup.ts             # Prefix, Helmet, CORS, pipes, Swagger, Socket.IO adapter
│   └── main.ts                  # Bootstrap
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── runners/
│   ├── support/
│   └── live/
├── generated/prisma/            # Generated client (gitignored)
├── .env.example                 # Environment contract
├── prisma.config.ts             # Prisma 7 schema/migrations configuration
├── vercel.json                  # Internal cron schedule definitions
├── package.json
└── README.md
```

> Local-only folders such as `context/`, `design/`, `.agents/`, and `.vercel/` are gitignored and not part of the tracked repository.

---

## Scope & Boundaries

### Supported in V1

- Better Auth sessions, viewer context, registration approval, RBAC, Team scope
- Admin, Member, Team, and profile management
- Task lifecycle, categories, safe cancellation, assignment, self-claim, release, recurrence, GLOBAL distribution, flexible bulk targeting/idempotency, attachments
- Versioned submissions, author-only editable revisions, pending review queue, reviews, revision flow, evidence attachments, capability reporting, proxied downloads
- Member-to-Admin promotion requests and Super Admin approvals with blocker checks
- Private Admin/Super Admin Todos
- Activity and Notifications
- Performance, Dashboard, KPI workspace, and Management Reports
- Operix Connect channels, DMs, presence, search, DM notifications, AI summaries, `/connect` Socket.IO
- Documents and advisory document AI analysis
- Ask Operix and owner-private Open Ops AI conversations
- Excel import previews, error reports, controlled historical import, formula-safe exports
- Inventory V1 categories, stock ledger, returnable assignments, returns
- Internal task automation and registration cleanup endpoints

### Deliberately deferred / out of scope

- Distributed real-time fan-out (multi-instance/Redis adapter, serverless WebSockets)
- Connect stemming/prefix/substring/fuzzy search, saved searches, search analytics
- Channel, mention, email, push, and digest notifications
- AI streaming, organization-wide chat search, retention policies, saved summaries, output-language selection, automatic business actions
- CSV/PDF exports, stored/scheduled exports, Management Report attachments, Inventory attachments
- Inventory warehouse/procurement/batch/expiry/serial/barcode/valuation
- Automatic task assignment and billing/subscription modules
- Production deployment hardening beyond documented build/runtime configuration

---

## Further Documentation

All links below resolve to tracked files in this repository:

| Document                                                                               | Purpose                                                     |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [`resource/PRD.md`](./resource/PRD.md)                                                 | Product requirements, roles, workflows, acceptance criteria |
| [`resource/stage-a-handoff.md`](./resource/stage-a-handoff.md)                         | Architecture, authorization, and verification decisions     |
| [`resource/stage-a-risk-signoff.md`](./resource/stage-a-risk-signoff.md)               | Residual risks and sign-off notes                           |
| [`resource/better-auth-route-inventory.md`](./resource/better-auth-route-inventory.md) | Better Auth route security decisions                        |
| [`resource/ai-ops-b1-handoff.md`](./resource/ai-ops-b1-handoff.md)                     | Open Ops conversation contract and safety behavior          |
| [`resource/ai-ops-b1-contract.md`](./resource/ai-ops-b1-contract.md)                   | Open Ops API contract                                       |
| [`resource/connect-b3-handoff.md`](./resource/connect-b3-handoff.md)                   | Connect real-time transport and single-instance limits      |
| [`resource/connect-b4-handoff.md`](./resource/connect-b4-handoff.md)                   | Connect message search authorization and query rules        |
| [`resource/connect-ai1-handoff.md`](./resource/connect-ai1-handoff.md)                 | Connect AI summary contract                                 |
| [`resource/connect-n1-handoff.md`](./resource/connect-n1-handoff.md)                   | Connect Direct Message notifications                        |
| [`resource/excel/step-17d-contract.md`](./resource/excel/step-17d-contract.md)         | Historical Task import contract and conflict handling       |

---

<div align="center">

**Operix Backend** — _Work → Activity → Data → Analytics → Decision._

</div>
