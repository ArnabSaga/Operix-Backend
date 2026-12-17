<div align="center">

# Operix

### Pharmaceutical Workload and Operations Management Platform

**A production grade NestJS backend for replacing spreadsheet driven operations with secure workflows, Task recurrence, global work distribution, private Todos, audit trails, analytics, file evidence, Excel migration, and Team scoped inventory.**

<br />

[![Node.js](https://img.shields.io/badge/Node.js-22.12%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?style=for-the-badge&logo=nestjs&logoColor=white)](https://nestjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16%2B-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Prisma](https://img.shields.io/badge/Prisma-7.9.1-2D3748?style=for-the-badge&logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Status](https://img.shields.io/badge/Status-Backend%20V1%20Core-0F766E?style=for-the-badge)](#)

<br />

[API Health](http://localhost:5000/api/v1/health) · [Swagger Docs](http://localhost:5000/api/docs) · [Architecture](./context/architecture.md) · [Progress Tracker](./context/progress-tracker.md)

</div>

<!-- ---

## Project Preview

<div align="center">

![Operix project preview](./public/preview.png)

_Preview placeholder for the Operix operational dashboard and workflow surface._

![Operix dashboard preview](./public/dashboard-preview.png)

_Preview placeholder for workload, performance, inventory, and reporting analytics._

</div>

> Screenshots are placeholders. Add real UI captures when the frontend is connected.

--- -->

## Project Overview

**Operix** is a backend platform for pharmaceutical workload and operations management. It replaces fragmented Excel trackers with a centralized, role scoped system where operational work moves through defined workflows, every important action is audited, and analytics are derived from real business data.

The platform is designed for organizations that need more than basic task CRUD. It supports Admin and Member responsibility boundaries, Task ownership and responsibility separation, TEAM and GLOBAL work classification, recurring DIRECT Tasks, opt in Member self claim, management report approval, file evidence, Excel migration, dynamic XLSX exports, private Todo checklists, and Inventory V1.

At its core, Operix follows one product principle:

```text
Work → Activity → Data → Analytics → Decision
```

---

## Why This Project Matters

Spreadsheet based operational tracking is flexible, but it is difficult to govern. Ownership becomes unclear, revisions overwrite history, reports drift from source data, and leadership loses confidence in the numbers.

Operix turns that workflow into a backend system with:

- strict role isolation across `SUPER_ADMIN`, `ADMIN`, and `MEMBER`;
- deterministic Task and Management Report workflows;
- immutable submission, review, Activity, and Inventory ledgers;
- recurring Task occurrences, reminders, and optional GLOBAL in app distribution;
- derived dashboards and performance metrics from the database source of truth;
- controlled Excel import and export without making Excel a parallel database.

It is intentionally built as a serious backend product, not a demo dashboard. The interesting engineering work lives in scoped authorization, transactional workflow integrity, idempotent import behavior, safe file handling, and analytics consistency.

---

## Tech Stack

| Layer          | Technology                           | Role in the system                                                                |
| -------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| Runtime        | Node.js 22.12 plus ESM               | Modern JavaScript runtime for the NestJS API                                      |
| Framework      | NestJS 11                            | Modular backend architecture, dependency injection, guards, controllers, services |
| Language       | TypeScript strict mode               | Strong compile time safety across DTOs, services, and Prisma types                |
| Database       | PostgreSQL                           | Relational source of truth, constraints, indexes, transactional integrity         |
| ORM            | Prisma 7                             | Multi file schema, generated typed client, migrations                             |
| Authentication | Better Auth                          | Session based authentication with Operix viewer context                           |
| Authorization  | Custom guards and scope policies     | Role isolation and Team scoped access control                                     |
| Files          | Cloudinary plus storage abstraction  | Authenticated Task and Submission attachments                                     |
| Excel          | SheetJS CE 0.20.3                    | XLSX import preview, error reporting, controlled imports, dynamic exports         |
| Email          | Nodemailer, EJS, Juice, html-to-text | Templated Task, Welcome, and Better Auth password-reset SMTP email                |
| Security       | Helmet, CORS, Nest throttler         | HTTP hardening, trusted origins, rate limiting                                    |
| Testing        | Jest, Supertest                      | Unit and integration test runners                                                 |
| Tooling        | ESLint, Prettier, Prisma CLI         | Quality gates and schema verification                                             |

---

## Architecture and Internal Workflow

Operix is a decoupled backend API. The frontend consumes REST endpoints under `/api/v1`, while the backend owns authentication, authorization, business workflow, database writes, and derived analytics.

```text
Client
  ↓
NestJS HTTP Layer
  ↓
ViewerContextGuard
  ↓
AccountStatusGuard
  ↓
OperixRoleGuard
  ↓
Controller DTO validation
  ↓
Service business logic
  ↓
Serializable transaction when needed
  ↓
Prisma
  ↓
PostgreSQL
```

### Request Lifecycle

| Layer       | Responsibility                                                             |
| ----------- | -------------------------------------------------------------------------- |
| Client      | Sends authenticated REST requests to `/api/v1`                             |
| Guards      | Resolve viewer identity, enforce account status, enforce role requirements |
| Controllers | Stay thin, validate DTOs, pass `OperixViewer` to services                  |
| Services    | Own scope checks, business rules, transactions, Activity, Notifications    |
| Prisma      | Performs typed database reads and writes                                   |
| PostgreSQL  | Stores operational truth and enforces critical constraints                 |

### Core Modules

```text
Auth → Viewer Context → Team Scope
  ↓
Users and Teams
  ↓
Tasks → Owner → Responsibility → Direct Completion or Submission/Review → Activity
  ↓
Recurring Task Series → Occurrences → Reminders and GLOBAL Distribution
  ↓
Performance and Dashboard Analytics
  ↓
Management Reports
  ↓
Files and Attachments
  ↓
Excel Import / Export
  ↓
Inventory Ledger
```

---

## API Endpoints and Data Flow

All routes are prefixed with:

```text
/api/v1
```

### Health, Auth, and Viewer

| Method  | Route                              | Purpose                                             |
| ------- | ---------------------------------- | --------------------------------------------------- |
| `GET`   | `/health`                          | Health check                                        |
| `POST`  | Better Auth routes under `/auth/*` | Sign in, sign out, session, and auth provider flows |
| `GET`   | `/viewer/me`                       | Resolve active Operix viewer context                |
| `GET`   | `/profile`                         | Read the caller own stored profile                  |
| `PATCH` | `/profile`                         | Update the caller own name and designation          |

Native Better Auth password reset routes include:

| Method | Route                          | Purpose                                  |
| ------ | ------------------------------ | ---------------------------------------- |
| `POST` | `/auth/request-password-reset` | Request a non-enumerating password reset |
| `POST` | `/auth/reset-password`         | Submit a Better Auth-issued reset token  |

### User and Team Management

| Method  | Route                    | Purpose                          |
| ------- | ------------------------ | -------------------------------- |
| `POST`  | `/admins`                | Create Admin account             |
| `GET`   | `/admins`                | List Admins                      |
| `GET`   | `/admins/:adminId`       | Get Admin detail                 |
| `PATCH` | `/admins/:adminId`       | Update Admin                     |
| `POST`  | `/members`               | Create Member account            |
| `GET`   | `/members`               | List Members in authorized scope |
| `GET`   | `/members/:memberId`     | Get Member detail                |
| `PATCH` | `/members/:memberId`     | Update Member                    |
| `POST`  | `/teams`                 | Create Team                      |
| `GET`   | `/teams`                 | List Teams                       |
| `GET`   | `/teams/:teamId`         | Get Team detail                  |
| `PATCH` | `/teams/:teamId`         | Update Team                      |
| `POST`  | `/teams/:teamId/members` | Assign Member to Team            |

### Task, Submission, Review, and Attachments

| Method   | Route                                         | Purpose                                |
| -------- | --------------------------------------------- | -------------------------------------- |
| `POST`   | `/tasks`                                      | Create Task                            |
| `GET`    | `/tasks`                                      | List globally visible Task metadata    |
| `GET`    | `/tasks/:taskId`                              | Get Task detail                        |
| `GET`    | `/tasks/:taskId/history`                      | Get Task status history                |
| `POST`   | `/tasks/:taskId/assignments`                  | Assign/reassign Responsible User       |
| `PATCH`  | `/tasks/:taskId/self-claim`                   | Owner/Super Admin toggles self claim   |
| `POST`   | `/tasks/:taskId/claim`                        | Member claims eligible unassigned Task |
| `POST`   | `/tasks/:taskId/start`                        | Responsible User starts Task           |
| `POST`   | `/tasks/:taskId/complete`                     | Complete DIRECT Task                   |
| `PATCH`  | `/tasks/:taskId/distribution`                 | Reschedule pending GLOBAL distribution |
| `POST`   | `/tasks/:taskId/distribution/cancel`          | Cancel pending GLOBAL distribution     |
| `GET`    | `/task-recurrences/:recurrenceId`             | Get recurring series                   |
| `PATCH`  | `/task-recurrences/:recurrenceId`             | Update future series defaults          |
| `GET`    | `/task-recurrences/:recurrenceId/occurrences` | List series occurrences                |
| `POST`   | `/tasks/:taskId/submissions`                  | Submit or resubmit Task work           |
| `GET`    | `/submissions/:submissionId`                  | Get Submission detail                  |
| `POST`   | `/submissions/:submissionId/reviews`          | Admin reviews Submission               |
| `POST`   | `/tasks/:taskId/attachments`                  | Upload Task attachments                |
| `GET`    | `/tasks/:taskId/attachments`                  | List Task attachments                  |
| `DELETE` | `/tasks/:taskId/attachments/:attachmentId`    | Delete pending Task attachment         |
| `GET`    | `/submissions/:submissionId/attachments`      | List Submission attachments            |
| `GET`    | `/files/:fileId/download`                     | Authorized proxied file download       |

Task metadata and lifecycle history are visible to every active authenticated role. Attachment, file, submission, review, Dashboard, report, Activity, and Inventory authorization remains independently scoped. `Task.createdById` is the immutable Owner; `TaskAssignment.responsibleUserId` is the current executor.

Only the current Responsible User may start a Task. A DIRECT Task in `IN_PROGRESS` with a current active assignment may be completed by the Responsible User, by a Super Admin through administrative override, or by the current Team Admin for a TEAM Task. Team Admin override does not apply to GLOBAL Tasks, and administrative completion does not change Task responsibility.

Tasks may be `TEAM` scoped with a Team, or `GLOBAL` with no Team. GLOBAL Tasks are Super Admin created, DIRECT only, and may optionally distribute in app Notifications to active users. Recurring Tasks are DIRECT weekly/monthly series with one persisted reminder per occurrence. Recurring GLOBAL Tasks can also create one distribution per occurrence. Member self claim is opt in, one time only, unassigned only, and never recurring.

Task attachments are shared Task reference files. Super Admins and Owner Admins may upload or delete eligible Task attachments. The current Responsible Member may upload during the pre execution edit window and may delete only files they uploaded. After a GLOBAL distribution is sent, Owner Admin and Super Admin reference file mutation remains locked, while the current Responsible Member may still manage only their own uploads until execution starts. GLOBAL Task attachments are readable by active users; TEAM and Submission artifact scopes remain isolated.

### Todo

| Method   | Route                     | Purpose                                  |
| -------- | ------------------------- | ---------------------------------------- |
| `POST`   | `/todos`                  | Create private Todo for Super/Admin user |
| `GET`    | `/todos`                  | List own Todos with filters and sorting  |
| `GET`    | `/todos/summary`          | Own Todo summary counts                  |
| `GET`    | `/todos/:todoId`          | Get own Todo detail                      |
| `PATCH`  | `/todos/:todoId`          | Update own Todo                          |
| `POST`   | `/todos/:todoId/complete` | Idempotently complete Todo               |
| `POST`   | `/todos/:todoId/reopen`   | Idempotently reopen Todo                 |
| `DELETE` | `/todos/completed`        | Clear own completed Todos                |
| `DELETE` | `/todos/:todoId`          | Delete own Todo                          |

Todos are private PostgreSQL backed checklist items for active `SUPER_ADMIN` and `ADMIN` users only. They never create Activity, Notification, email, recurrence, or Task records.

### AI Assistant and Open Ops

| Method   | Route                                                   | Purpose                                                |
| -------- | ------------------------------------------------------- | ------------------------------------------------------ |
| `POST`   | `/assistant/ask`                                        | Stateless Ask Operix question (existing contract)      |
| `POST`   | `/assistant/conversations`                              | Create an owner-private Open Ops conversation          |
| `GET`    | `/assistant/conversations`                              | List own conversations with pagination                 |
| `GET`    | `/assistant/conversations/:conversationId`              | Get one own conversation                               |
| `PATCH`  | `/assistant/conversations/:conversationId`              | Rename one own conversation                            |
| `DELETE` | `/assistant/conversations/:conversationId?confirm=true` | Delete one own conversation with explicit confirmation |
| `GET`    | `/assistant/conversations/:conversationId/messages`     | Paginated chronological own conversation history       |
| `POST`   | `/assistant/conversations/:conversationId/messages`     | Send a message and persist the validated answer pair   |

Open Ops conversations are private to their authenticated owner. They reuse the existing `AiService` and Ask Operix planner/answer pipeline, remain advisory and read-only, and never mutate business records. See `resource/ai-ops-b1-handoff.md` and `resource/ai-ops-b1-contract.md`.

### Activity, Notifications, Performance, Dashboard

| Method  | Route                                 | Purpose                                                      |
| ------- | ------------------------------------- | ------------------------------------------------------------ |
| `GET`   | `/activities`                         | Scoped Activity feed                                         |
| `GET`   | `/notifications`                      | User notification inbox                                      |
| `GET`   | `/notifications/unread-count`         | Unread notification count                                    |
| `PATCH` | `/notifications/:notificationId/read` | Mark one notification read                                   |
| `PATCH` | `/notifications/read-all`             | Mark all notifications read                                  |
| `GET`   | `/performance/members`                | Member performance metrics                                   |
| `GET`   | `/performance/members/:memberId`      | Single Member performance                                    |
| `GET`   | `/performance/teams/:teamId`          | Team performance metrics                                     |
| `GET`   | `/dashboard/overview`                 | Role aware dashboard overview                                |
| `GET`   | `/dashboard/workload`                 | Team and Member workload analytics                           |
| `GET`   | `/dashboard/trends`                   | UTC zero filled completion trend                             |
| `GET`   | `/kpi/workspace`                      | Scoped objectives, target comparisons and monthly attainment |
| `POST`  | `/kpi/objectives`                     | Super Admin creates an objective from linked Tasks           |
| `PUT`   | `/kpi/targets`                        | Super Admin sets a monthly Task metric target                |

### Management Reports

| Method  | Route                       | Purpose                                    |
| ------- | --------------------------- | ------------------------------------------ |
| `POST`  | `/reports`                  | Admin creates draft Management Report      |
| `GET`   | `/reports`                  | List scoped Reports                        |
| `GET`   | `/reports/:reportId`        | Get Report detail with versions and review |
| `PATCH` | `/reports/:reportId`        | Update draft or revision required Report   |
| `POST`  | `/reports/:reportId/submit` | Submit immutable Report version            |
| `POST`  | `/reports/:reportId/review` | Super Admin approves or requests revision  |

### Excel Import and Export

| Method | Route                                    | Purpose                                 |
| ------ | ---------------------------------------- | --------------------------------------- |
| `POST` | `/imports/members/preview`               | Preview Member legacy workbook          |
| `POST` | `/imports/members/error-report`          | Generate Member import error workbook   |
| `POST` | `/imports/members`                       | Enrich existing Member designation      |
| `POST` | `/imports/historical-tasks/preview`      | Preview historical Task workbook        |
| `POST` | `/imports/historical-tasks/error-report` | Generate historical Task error workbook |
| `POST` | `/imports/historical-tasks`              | Import terminal historical Tasks        |
| `GET`  | `/exports/tasks`                         | Export Tasks XLSX                       |
| `GET`  | `/exports/performance/members`           | Export Member Performance XLSX          |
| `GET`  | `/exports/performance/teams/:teamId`     | Export Team Performance XLSX            |
| `GET`  | `/exports/dashboard/workload`            | Export Dashboard Workload XLSX          |
| `GET`  | `/exports/dashboard/trends`              | Export Dashboard Trends XLSX            |
| `GET`  | `/exports/management-reports`            | Export Management Reports XLSX          |

Historical Task import is Super Admin only. Preview reports
`HISTORICAL_TEAM_MEMBERSHIP_CONFLICT` warnings when an assignee no longer belongs
to the workbook's Team. The import keeps the source Team and requires
`acknowledgeCrossTeamHistory=true` on the execution request; without it the
request fails with `409 IMPORT_EXECUTION_BLOCKED` and writes nothing. See
`resource/excel/step-17d-contract.md`. There is no Historical Import screen in the
frontend; the API is the operator interface.

### Inventory

| Method  | Route                                          | Purpose                          |
| ------- | ---------------------------------------------- | -------------------------------- |
| `POST`  | `/inventory/categories`                        | Create global Inventory Category |
| `GET`   | `/inventory/categories`                        | List Categories                  |
| `GET`   | `/inventory/categories/:categoryId`            | Get Category detail              |
| `PATCH` | `/inventory/categories/:categoryId`            | Update Category                  |
| `POST`  | `/inventory/items`                             | Create Team scoped Item          |
| `GET`   | `/inventory/items`                             | List Items with stock state      |
| `GET`   | `/inventory/items/:itemId`                     | Get Item detail                  |
| `PATCH` | `/inventory/items/:itemId`                     | Update Item catalog fields       |
| `POST`  | `/inventory/items/:itemId/stock-in`            | Increase stock                   |
| `POST`  | `/inventory/items/:itemId/stock-out`           | Consumable stock out             |
| `POST`  | `/inventory/items/:itemId/adjustments`         | Audited stock correction         |
| `POST`  | `/inventory/items/:itemId/assignments`         | Assign returnable item to Member |
| `GET`   | `/inventory/assignments`                       | List scoped assignments          |
| `GET`   | `/inventory/assignments/:assignmentId`         | Get assignment detail            |
| `POST`  | `/inventory/assignments/:assignmentId/returns` | Partial or full return           |
| `GET`   | `/inventory/transactions`                      | Stock ledger history             |
| `GET`   | `/inventory/summary`                           | Scoped inventory summary         |

### Data Flow

```text
User action
  ↓
Frontend request
  ↓
NestJS route and guards
  ↓
DTO validation
  ↓
Service scope check
  ↓
Prisma query or serializable transaction
  ↓
Activity / Notification when part of business transaction
  ↓
Safe response mapper
  ↓
Frontend state update
```

---

## Key Features

### Workflow and Operations

- **Task lifecycle engine** with assignment, start, submission, review, revision, completion, and cancellation.
- **TEAM and GLOBAL Task model** with global metadata visibility but independent mutation, artifact, and analytics policies.
- **Direct completion and recurring Task series** with weekly/monthly anchors, per occurrence reminders, and future only recurrence updates.
- **GLOBAL Task distribution** for in app organization wide awareness, including immediate, scheduled, and recurring occurrence broadcasts.
- **Member self claim** for opt in one time unassigned TEAM or GLOBAL Tasks.
- **Submission versioning** that preserves each submitted attempt.
- **Admin submitted Management Reports** with immutable submitted versions and Super Admin review.
- **Private Todo system** for Super Admin/Admin personal checklist work, isolated from Tasks and audit streams.
- **Inventory V1** with stock movements, returnable assignments, returns, and immutable ledger history.

### Security and Governance

- **Role based access control** for `SUPER_ADMIN`, `ADMIN`, and `MEMBER`.
- **Account status enforcement** for inactive and suspended users.
- **Scope policies** that prevent cross Team data leakage.
- **Privacy safe not found behavior** for scoped resources.
- **Owner-private AI conversation history** with server-derived ownership, bounded multi-turn context and advisory read-only AI answers.

### Analytics and Reporting

- **Dashboard overview, workload, and trends** derived from operational data.
- **Performance metrics** for Members and Teams.
- **Activity feed** for auditable business events.
- **Dynamic XLSX exports** for authorized operational datasets.

### Files and Excel

- **Authenticated file storage** through a provider neutral storage abstraction.
- **Proxied downloads** that never expose storage credentials.
- **Task attachment hardening** with Super Admin, Owner Admin, and current Responsible Member upload authority, Member own upload deletion, pre execution edit windows, sent distribution locks, safe uploader objects, JPEG alias normalization, and OOXML binary validation.
- **Excel migration previews and error reports** for legacy Member and historical Task workbooks.
- **Formula safe spreadsheet output** to protect generated workbooks.

### Rate Limiting and Automation

- **Standardized `RATE_LIMITED` responses** with positive `Retry-After` headers.
- **PostgreSQL backed distributed limits** for selected authenticated Todo mutations.
- **Protected internal automation** for registration cleanup and Task automation, including reminders, recurrence reconciliation, and due GLOBAL distribution fan out.

---

## Installation and Local Setup

### Prerequisites

- Node.js `22.12.0` or newer
- pnpm `10.28.0`
- PostgreSQL

### 1. Clone the repository

```bash
git clone <your-repository-url>
cd Operix-Backend
```

### 2. Install dependencies

```bash
pnpm install --frozen-lockfile
```

### 3. Configure environment

```bash
Copy-Item .env.example .env
```

For macOS or Linux:

```bash
cp .env.example .env
```

Fill in at minimum:

```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/operix
BETTER_AUTH_SECRET=replace_with_a_secure_32_character_secret
BETTER_AUTH_URL=http://localhost:5000
FRONTEND_URL=http://localhost:3000
FRONTEND_APP_URL=http://localhost:3000
```

### 4. Prepare the database

```bash
pnpm prisma:validate
pnpm prisma:generate
pnpm prisma:migrate
```

`pnpm prisma:migrate` is the development command (`prisma migrate dev`). It may
reset data and must never run against a deployed environment; production uses
`pnpm prisma:deploy` instead.

Optional initial Super Admin seed:

```bash
pnpm seed:super-admin
```

### 5. Start development server

```bash
pnpm dev
```

The API runs at:

```text
http://localhost:5000/api/v1
```

Swagger runs at:

```text
http://localhost:5000/api/docs
```

when `SWAGGER_ENABLED=true`.

---

## Environment Variables

| Variable                         | Purpose                                | Example                                             |
| -------------------------------- | -------------------------------------- | --------------------------------------------------- |
| `NODE_ENV`                       | Runtime mode                           | `development`                                       |
| `PORT`                           | API server port                        | `5000`                                              |
| `DATABASE_URL`                   | PostgreSQL connection string           | `postgresql://user:pass@localhost:5432/operix`      |
| `TEST_DATABASE_URL`              | Isolated integration test database     | `postgresql://user:pass@localhost:5432/operix_test` |
| `BETTER_AUTH_SECRET`             | Better Auth secret, 32 plus characters | `replace_with_secure_secret`                        |
| `BETTER_AUTH_URL`                | Backend canonical auth URL             | `http://localhost:5000`                             |
| `FRONTEND_URL`                   | Trusted CORS origin                    | `http://localhost:3000`                             |
| `FRONTEND_APP_URL`               | Browser deep link and email URL        | `http://localhost:3000`                             |
| `SWAGGER_ENABLED`                | Enables Swagger docs                   | `true`                                              |
| `SMTP_ENABLED`                   | Enables explicit SMTP delivery events  | `false`                                             |
| `SMTP_HOST`                      | SMTP host when email is enabled        | `smtp.example.com`                                  |
| `SMTP_PORT`                      | SMTP port                              | `587`                                               |
| `SMTP_SECURE`                    | SMTP TLS mode                          | `false`                                             |
| `SMTP_USER`                      | SMTP username                          | `mailer@example.com`                                |
| `SMTP_PASS`                      | SMTP password                          | `********`                                          |
| `SMTP_FROM_EMAIL`                | Sender email                           | `noreply@example.com`                               |
| `SMTP_FROM_NAME`                 | Sender display name                    | `Operix`                                            |
| `SEED_SUPER_ADMIN_EMAIL`         | Seed Super Admin email                 | `chief@example.com`                                 |
| `SEED_SUPER_ADMIN_PASSWORD`      | Seed Super Admin password              | `ChangeMe123!`                                      |
| `SEED_SUPER_ADMIN_NAME`          | Seed Super Admin name                  | `Chief Admin`                                       |
| `THROTTLE_TTL_MS`                | Rate limit window in milliseconds      | `60000`                                             |
| `THROTTLE_LIMIT`                 | Requests per throttle window           | `100`                                               |
| `FILE_STORAGE_ENABLED`           | Enables Cloudinary backed file storage | `false`                                             |
| `CLOUDINARY_CLOUD_NAME`          | Cloudinary cloud name                  | `operix-cloud`                                      |
| `CLOUDINARY_API_KEY`             | Cloudinary API key                     | `1234567890`                                        |
| `CLOUDINARY_API_SECRET`          | Cloudinary API secret                  | `********`                                          |
| `CLOUDINARY_FOLDER`              | Cloudinary folder prefix               | `operix`                                            |
| `OPERIX_BUSINESS_TIMEZONE`       | Business timezone for recurrence dates | `Asia/Dhaka`                                        |
| `CRON_SECRET`                    | Internal cron bearer secret            | `replace_with_secure_secret`                        |
| `API_RATE_LIMIT_SECRET`          | Generic rate-limit HMAC secret         | `replace_with_32_plus_character_secret`             |
| `REGISTRATION_RATE_LIMIT_SECRET` | Registration HMAC rate-limit secret    | `replace_with_32_plus_character_secret`             |

> Keep real `.env` files local. Do not commit runtime secrets.

---

## Folder Structure

```bash
Operix-Backend/
 ┣ context/                  # Architecture, build plan, standards, progress tracker
 ┣ prisma/
 ┃ ┣ migrations/             # Prisma migration history
 ┃ ┗ schema/                 # Multi file Prisma schema
 ┣ resource/
 ┃ ┣ PRD.md                  # Product requirements
 ┃ ┗ excel/                  # Excel mapping and import/export contracts
 ┣ src/
 ┃ ┣ config/                 # Environment validation and resolved configuration
 ┃ ┣ database/               # Prisma module and service
 ┃ ┣ modules/
 ┃ ┃ ┣ auth/                 # Better Auth integration and viewer context
 ┃ ┃ ┣ profile/              # Self-service profile read and permitted update
 ┃ ┃ ┣ user-management/      # Admin and Member management
 ┃ ┃ ┣ team/                 # Team and TeamMember ownership
 ┃ ┃ ┣ task/                 # Task lifecycle and attachments
 ┃ ┃ ┣ todo/                 # Private Todo checklist APIs
 ┃ ┃ ┣ submission/           # Submissions, reviews, and submission files
 ┃ ┃ ┣ activity/             # Activity feed
 ┃ ┃ ┣ notification/         # Notification inbox
 ┃ ┃ ┣ performance/          # Performance calculators and endpoints
 ┃ ┃ ┣ management-report/    # Admin submitted reports
 ┃ ┃ ┣ dashboard/            # Derived dashboard analytics
 ┃ ┃ ┣ import/               # Excel previews and controlled imports
 ┃ ┃ ┣ export/               # Dynamic XLSX exports
 ┃ ┃ ┣ file/                 # Proxied file downloads
 ┃ ┃ ┗ inventory/            # Stock ledger and returnable assignment module
 ┃ ┣ shared/                 # Cross cutting infrastructure
 ┃ ┣ app.module.ts           # Root Nest module
 ┃ ┗ main.ts                 # Application bootstrap
 ┣ tests/
 ┃ ┣ unit/                   # Unit tests
 ┃ ┣ integration/            # Integration tests
 ┃ ┣ runners/                # Jest runner configs
 ┃ ┗ support/                # Test server and fixtures
 ┣ generated/prisma/         # Generated Prisma client
 ┣ .env.example              # Environment contract
 ┣ package.json              # Scripts and dependencies
 ┗ README.md
```

---

## Development Scripts

| Command                 | Purpose                                        |
| ----------------------- | ---------------------------------------------- |
| `pnpm dev`              | Start NestJS in watch mode                     |
| `pnpm build`            | Compile the application                        |
| `pnpm start:prod`       | Run compiled production build                  |
| `pnpm typecheck`        | Run TypeScript without emitting                |
| `pnpm lint`             | Run ESLint                                     |
| `pnpm lint:fix`         | Auto fix lint issues                           |
| `pnpm format:check`     | Check Prettier formatting                      |
| `pnpm format`           | Format source and test files                   |
| `pnpm prisma:validate`  | Validate Prisma schema                         |
| `pnpm prisma:generate`  | Generate Prisma client                         |
| `pnpm prisma:migrate`   | Run development migrations (`migrate dev`)     |
| `pnpm prisma:deploy`    | Apply migrations safely (`migrate deploy`)     |
| `pnpm seed:super-admin` | Seed initial Super Admin                       |
| `pnpm test:unit`        | Run unit tests                                 |
| `pnpm test:integration` | Run integration tests with `TEST_DATABASE_URL` |
| `pnpm test:ai:live`     | Run the opt-in real-provider AI smoke          |
| `pnpm verify`           | Run the full verification pipeline             |

---

## Quality Gate

Recommended before handing off a backend change:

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

Integration tests require a separate test database:

```bash
pnpm test:integration
```

Never run destructive integration tests against a development or production database.

The AI live smoke is opt-in and makes real provider calls. It is excluded from
both Jest runners and runs on plain Node against the compiled build:

```bash
RUN_LIVE_AI_TESTS=true pnpm test:ai:live
```

It requires `AI_ENABLED=true`, `GEMINI_API_KEY`, and `GEMINI_MODEL`, prints no
key, prompt, or raw provider payload, and covers structured output, the shared
deadline, provider error classification, and every AI feature's real schema and
validator. Without `RUN_LIVE_AI_TESTS=true` it skips and exits successfully.

---

## Production Deployment

### Toolchain

| Requirement | Version                                             |
| ----------- | --------------------------------------------------- |
| Node.js     | `>=22.12.0` (`engines`)                             |
| pnpm        | `10.28.0` (`packageManager`)                        |
| PostgreSQL  | 13 or newer (`gen_random_uuid()`); verified on 18.1 |

The Prisma CLI (`prisma`) is a **devDependency**, so the build/release stage must
install dev dependencies. The runtime image only needs production dependencies.

### 1. Install dependencies

```bash
pnpm install --frozen-lockfile
```

### 2. Generate the Prisma Client

The generated client lives in the Git-ignored `generated/prisma` directory, so a
clean checkout has none. `pnpm build` runs `prisma generate` itself, and the
command can also be run explicitly:

```bash
pnpm prisma:validate
pnpm prisma:generate
```

Generation is offline: `prisma.config.ts` only supplies `datasource.url` when
`DATABASE_URL` is set, so no database connection is opened and nothing is
written to the database.

### 3. Apply migrations

```bash
DATABASE_URL=<postgres-url> pnpm prisma:deploy
```

`prisma:deploy` is `prisma migrate deploy`: forward-only, no reset, no prompt.
Never use `pnpm prisma:migrate` (`migrate dev`) outside development.

### 4. Build and start

```bash
pnpm build          # prisma generate + nest build -> dist/
pnpm start:prod     # node dist/src/main.js
```

### 5. Required environment variables (names only)

Core: `DATABASE_URL`, `BETTER_AUTH_SECRET` (at least 32 characters),
`BETTER_AUTH_URL`, `FRONTEND_URL`, `FRONTEND_APP_URL`, `OPERIX_BUSINESS_TIMEZONE`,
`NODE_ENV=production`, `PORT`.

Secrets (at least 32 characters each): `REGISTRATION_RATE_LIMIT_SECRET`,
`API_RATE_LIMIT_SECRET`, `CRON_SECRET`.

Optional features: `SWAGGER_ENABLED`, `THROTTLE_TTL_MS`, `THROTTLE_LIMIT`,
`SMTP_*`, `FILE_STORAGE_ENABLED`, `CLOUDINARY_*`, `AI_ENABLED`, `AI_PROVIDER`,
`GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_TIMEOUT_MS`, and the `CONNECT_*` real-time
tunables listed in `.env.example`.

`.env.example` lists every key with an empty value; it never contains real
credentials. Never commit a filled `.env`.

### 6. Frontend build-time API configuration

The frontend reads `NEXT_PUBLIC_API_BASE_URL` at **build** time, so it must be set
in the build environment, not only at runtime:

```bash
NEXT_PUBLIC_API_BASE_URL=<public-api-origin> pnpm install --frozen-lockfile
NEXT_PUBLIC_API_BASE_URL=<public-api-origin> pnpm build
pnpm start
```

Scope this variable to the build (and to `pnpm dev`/`pnpm start` if needed). Do not
export it globally in a shell that also runs `pnpm test`: the Vitest suite asserts
URL construction against its own default and fails when the variable is injected.

### 7. Development-only versus production-only commands

| Development only                                            | Production                              |
| ----------------------------------------------------------- | --------------------------------------- |
| `pnpm dev`, `pnpm start:debug`                              | `pnpm start:prod`                       |
| `pnpm prisma:migrate` (`migrate dev`)                       | `pnpm prisma:deploy` (`migrate deploy`) |
| `pnpm seed:super-admin` (first setup, or deliberate reseed) | —                                       |
| `pnpm test:ai:live` (spends provider quota)                 | —                                       |

### 8. Integration database requirements

Integration tests write and delete real rows. They require `TEST_DATABASE_URL`
pointing at a dedicated, disposable PostgreSQL instance with every migration
applied (`pnpm prisma:deploy` against that instance). Never point
`TEST_DATABASE_URL` at a shared, staging or production database.

The process environment must also define the variables listed above
(`FRONTEND_URL`, `FRONTEND_APP_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`,
`REGISTRATION_RATE_LIMIT_SECRET`, `API_RATE_LIMIT_SECRET`, `CRON_SECRET`,
`OPERIX_BUSINESS_TIMEZONE`). Locally that is usually a filled `.env`; CI injects
the same names. Suites that boot the full application validate them at startup,
so an empty environment fails before any test runs.

---

## Current Product Scope

### Supported

- Authentication and RBAC
- Admin and Member management
- Teams and Team membership
- Task lifecycle and assignment
- TEAM and GLOBAL Tasks with optional distribution
- Weekly/monthly recurring DIRECT Tasks and reminders
- Member self claim for eligible one time Tasks
- Submission and review workflow
- Task and Submission attachments
- Private Admin/Super Admin Todos
- Activity and Notifications
- EJS email templates for Task assignment, account Welcome, and password reset
- Performance and Dashboard analytics
- Admin submitted Management Reports
- Excel import previews, error reports, and controlled imports
- Dynamic XLSX exports
- Inventory V1
- Standardized local and selected distributed rate limiting
- Authenticated real-time Connect transport on a single Node instance
- Authorized Connect message search over PostgreSQL full-text
- Durable Direct Message notifications through the existing Notification system
- Advisory AI conversation summaries over authorized Connect history
- Owner-private Open Ops AI conversations with paginated history and bounded multi-turn context

### Deferred

- Distributed real-time fan-out (multi-instance/Redis adapter, serverless hosting)
- Connect search stemming, prefix/substring and fuzzy matching (`pg_trgm`)
- Connect saved searches and search analytics
- Channel, mention, email, push and digest notifications
- Saved AI summaries, summary history, shared summary caching and output-language selection
- AI conversation streaming, organization-wide chat search, retention policies and automatic business actions
- CSV and PDF exports
- Stored or scheduled exports
- Management Report attachments
- Inventory attachments
- Inventory Excel import/export
- Warehouse, procurement, valuation, batch, expiry, serial number, barcode
- Automatic task assignment
- Production deployment hardening

---

## Open Ops AI Conversations

AI-OPS-B1 adds owner-private persistent conversations on the existing Ask Operix
pipeline without changing `POST /api/v1/assistant/ask`.

- All active roles can create, list, read, rename and delete only their own
  conversations and retrieve paginated chronological message history.
- Each message turn runs the existing planner → authorized read → answer
  pipeline. Only a complete validated user/assistant pair is stored atomically;
  provider failures, timeouts, invalid output and AI-disabled requests store
  nothing.
- Ownership is derived from the session. Cross-user access returns a
  privacy-safe `404 ASSISTANT_CONVERSATION_NOT_FOUND`; role/team changes never
  transfer ownership or widen later data reads.
- Multi-turn context is bounded to the latest 12 messages / 6,000 characters,
  nonce-fenced as untrusted context, and never crosses conversations. Supported
  data stays limited to authorized Task queries and Admin/Super Admin Operations
  Snapshot. Open Ops is advisory and read-only.
- Send is throttled at 10 requests/minute per authenticated user through the
  existing per-user throttler; delete requires `?confirm=true`.
- Schema, migration, API contracts, security verification and frontend
  integration notes are documented in `resource/ai-ops-b1-handoff.md`.

---

## Connect AI Conversation Summaries

CONNECT-AI1 adds `POST /api/v1/connect/conversations/:conversationId/summary`,
an advisory summary of a conversation the caller can already read. It reuses the
existing `AiService`, Gemini provider, timeout and error mapping, and adds no
table, migration, gateway or frontend surface.

- Authorization is the ordinary Connect read gate: participant membership plus,
  for a TEAM channel, live Team eligibility. The gate runs again after generation
  so a Team transfer or membership revocation fails closed before the result is
  returned. Super Admin gets no implicit access to unrelated private DMs or
  unjoined private channels.
- Ranges: `LAST_50` (default), `UNREAD`, `TODAY` (UTC day) and `CUSTOM`.
  `CUSTOM` takes absolute ISO 8601 instants with an explicit offset, inclusive
  on both ends, at most 31 days. `UNREAD` follows the persisted read position and
  excludes the viewer's own messages.
- Input is capped at 200 messages and 20,000 characters; `LAST_50` is capped at 50. The newest messages are kept deterministically and the response reports
  `messages.truncated` plus a limitation whenever anything was omitted.
- Message bodies are untrusted JSON data inside a per-request nonce fence. The
  system instruction forbids following instructions from messages, retrieving
  other conversations, tool use, and inventing owners, deadlines or decisions.
- Output is strictly validated, including that cited source sequences belong to
  the exact input. An action item is never an Operix Task.
- Nothing is persisted: no summary, Task, Notification, Activity, message
  mutation or real-time event. Provider failures cannot affect messaging data.
- Limits: five requests per user per hour through the per-user throttler, plus a
  30-second in-process per-user/per-conversation cooldown. `AI_ENABLED` must be
  true. Provider data-handling approval remains a deployment prerequisite.

See `resource/connect-ai1-handoff.md`.

---

## Connect Direct Message Notifications

CONNECT-N1 makes a successfully persisted one-to-one Direct Message create one
in-app notification for the receiving participant. It reuses the existing
Notification model, list, unread-count, type filter and mark-read endpoints, and
adds no table, migration or gateway.

- The recipient is derived from the stored DIRECT conversation endpoints; the
  request cannot supply one, and the sender is never notified.
- The notification and the message are written in the same transaction, so a
  rollback leaves neither and a retry with the same `clientMessageId` cannot
  duplicate the notification.
- `type` is `DIRECT_MESSAGE_RECEIVED` and the public target is the conversation
  UUID (`targetType: CHAT_CONVERSATION`). The message body is never copied into
  the notification.
- After commit, `notification:created` delivers the exact REST notification
  payload to the receiver's private user room on `/connect`. It is never sent to
  a conversation room. Delivery is best effort; `GET /notifications` reconciles.
- Connect unread messages and global unread notifications stay separate
  counters and are never summed or synchronized silently.

Channel and mention notifications, email, push, digests and notification
preferences remain deferred. See `resource/connect-n1-handoff.md`.

---

## Connect Message Search

CONNECT-B4 adds `GET /api/v1/connect/search`, an authorized message search over
the CONNECT-B1 PostgreSQL full-text index. Every filter is optional: `q`,
`conversationId` (also the channel identifier), `senderId`, `from`, `to`, `sort`
(`relevance`, `newest`, `oldest`), `page` and `limit` (maximum 50).

Authorization is applied inside the SQL statement, not after it: the participant
row is a join predicate and a TEAM channel additionally requires live Team
membership or Team administration. A message the caller cannot read is never a
candidate and never affects `total`. A Super Admin has no bypass, an inaccessible
`conversationId` keeps the privacy-safe `404 CONNECT_CONVERSATION_NOT_FOUND`
result, and an unknown `senderId` returns an empty page.

The query uses `websearch_to_tsquery('simple', ...)` against the existing GIN
index, so it supports keywords, multiple keywords and quoted phrases but no
stemming, prefix, substring or fuzzy matching. Responses contain public UUIDs, a
decimal-string sequence, a plain-text excerpt (no HTML, safe for React text
rendering) and `relevance` only when `q` is present. Verification and the full
contract are in `resource/connect-b4-handoff.md`.

---

## Connect Real-Time Transport

CONNECT-B3 adds a Socket.IO namespace at `/connect` on the same HTTP server. It
authenticates the existing Better Auth session cookie during the handshake,
requires an `ACTIVE` account, and enforces the exact `FRONTEND_URL` Origin
allowlist before the upgrade. A socket names a public conversation UUID to
subscribe; the server runs the same access gate as REST and never accepts a
Socket.IO room name from a client.

Client events: `connect:subscribe`, `connect:unsubscribe`, `message:send`,
`message:read`, `typing:start`, `typing:stop`, `presence:heartbeat`,
`presence:activity`. Server events: `connect:ready`, `message:created`,
`read:updated`, `reaction:changed`, `typing:changed`, `presence:changed`,
`conversation:updated`, `notification:created`. Message acknowledgements return
the persisted row, and every payload uses public UUIDs plus decimal-string
sequences.

Publishing happens only after the database transaction commits, so a rollback
never emits an event. Socket delivery is best effort: PostgreSQL remains the
source of truth, and a reconnect recovers missed messages through the REST
`afterSequence` cursor. Presence, typing and socket rate limits are in-memory
and per process.

**Deployment limitation:** this transport is single-instance only. It requires a
long-lived Node process, and two instances would not share rooms, presence or
rate-limit buckets. Distributed readiness is blocked until a hosting target and
a shared adapter/bus are approved; no Redis or serverless deployment change is
included. See `resource/connect-b3-handoff.md`.

---

## License

This repository is currently marked as:

```text
ArnabSaga
```

Update the license before publishing as open source.

## Public Identifier Contract

Database primary keys remain private to the backend. API route parameters and response `id`/`*Id` fields use PostgreSQL-generated UUIDs for externally addressable records. Services translate those UUIDs into private IDs before scope checks and business operations. Employee IDs, task reference codes, SKUs, emails, and names remain supported business identifiers.

This is a coordinated breaking contract: clients must send public UUIDs and must not expect Prisma CUIDs. Better Auth still uses private identity internally, while browser sign-in/session responses and `GET /api/v1/viewer/me` expose public Operix identity only. See `resource/better-auth-route-inventory.md` for the auth-route security decisions.

---

<div align="center">

## Self Registration and Account Setup

Public applicants submit only their name and email through `POST /api/v1/registration-requests`. The API always returns the same accepted response for valid requests, while a PostgreSQL backed HMAC rate limit protects the public route. Applicants do not become Better Auth users until an active Super Admin approves them as an `ADMIN` or `MEMBER`.

Approval creates an inactive account and sends a native Better Auth password setup link. A successful setup activates only registration linked users whose setup is still required. Public Better Auth signup remains disabled. Registration receipt, setup, and rejection emails are explicit best effort SMTP events.

Required deployment secrets:

```env
REGISTRATION_RATE_LIMIT_SECRET=
CRON_SECRET=
```

The daily cleanup endpoint is `GET /api/v1/internal/cron/registration-cleanup` with `Authorization: Bearer <CRON_SECRET>`.

**Operix**
_A workflow first backend for operational clarity, auditability, and data driven decisions._

</div>
