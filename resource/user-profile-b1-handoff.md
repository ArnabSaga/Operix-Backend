# USER-PROFILE-B1 Handoff - Backend Foundation for the User Profile Page

Status: implemented locally and uncommitted on `Global-Task-Creation-Issue` at
baseline `cc16f1d`. This record is the canonical description of the User Profile
backend foundation. It is additive: it does not modify `resource/PRD.md`,
`resource/stage-a-handoff.md` sections 1-12, or any existing endpoint contract.

Scope: backend only. The frontend User Profile page was not started. Admin /
Approved, Edit Admin and Change Admin Status were not touched.

No Prisma schema change and no migration. The migration count stays unchanged.

## 1. What already existed and is reused

| Capability                              | Existing source                                                            | Reused as                                            |
| --------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------- |
| Authenticated identity                  | Better Auth session + `ViewerContextGuard`                                 | The only subject of both profile routes              |
| Account status enforcement              | `AccountStatusGuard`                                                       | Blocks `INACTIVE` and `SUSPENDED` before the service |
| Role gate                               | `OperixRoleGuard` + `@RequireRoles`                                        | Explicit `SUPER_ADMIN` / `ADMIN` / `MEMBER`          |
| Team membership and Team Admin relation | `TeamMember`, `Team.adminId`                                               | Read-only Team summary                               |
| Public identifiers                      | `publicId` UUIDs and `PublicIdPipe` conventions                            | Exposed instead of internal ids                      |
| Audit trail                             | `writeActivity` + action metadata allowlist                                | One `PROFILE_UPDATED` row per real change            |
| Error envelope                          | `AppException` + `GlobalExceptionFilter`                                   | `{ success, message, code, details }`                |
| Validation                              | Global `ValidationPipe` (`transform`, `whitelist`, `forbidNonWhitelisted`) | Rejects any undeclared property with `400`           |
| Admin / Member account editing          | `PATCH /admins/:id`, `PATCH /members/:id`, status routes                   | Unchanged and still authoritative                    |

The previous self-service surface was limited to the Better Auth session
(`GET /auth/get-session`), which returns identity but no Team context and is not
a write contract. `/viewer/me` remains the authorization viewer and was not
changed. `/members/:memberId` remains an Admin/Super Admin workflow; a Member
still has no route to another user's record.

## 2. New endpoints

```text
GET   /api/v1/profile
PATCH /api/v1/profile
```

Both require an authenticated active session. There is no `/:userId` variant, so
the route cannot address another account.

### `GET /api/v1/profile` -> `200`

```json
{
  "id": "8a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d",
  "name": "Avijit Dey",
  "email": "avijit.dey@operix.com",
  "emailVerified": true,
  "image": null,
  "employeeId": "EMP-0001",
  "designation": "Operations Lead",
  "role": "ADMIN",
  "status": "ACTIVE",
  "passwordSetupRequired": false,
  "team": null,
  "administeredTeams": [
    { "id": "0b0f1d2c-3a4b-4c5d-8e9f-001122334455", "name": "HELLO TEAM" }
  ],
  "editableFields": ["name", "designation"],
  "createdAt": "2026-12-09T00:00:00.000Z",
  "updatedAt": "2026-12-09T00:00:00.000Z"
}
```

Field rules:

| Field                     | Type           | Meaning                                                                 |
| ------------------------- | -------------- | ----------------------------------------------------------------------- |
| `id`                      | public UUID    | `User.publicId`; the internal id is never returned                      |
| `name`                    | string         | Stored `User.name`; self-editable                                       |
| `email`                   | string         | Stored `User.email`; read-only (email change is not a V1 workflow)      |
| `emailVerified`           | boolean        | Stored flag                                                             |
| `image`                   | string \| null | Stored `User.image`; read-only until an avatar write path exists        |
| `employeeId`              | string \| null | Administrator-owned; read-only                                          |
| `designation`             | string \| null | Stored; self-editable                                                   |
| `role`                    | enum           | `SUPER_ADMIN` / `ADMIN` / `MEMBER`; read-only                           |
| `status`                  | enum           | `ACTIVE` / `INACTIVE` / `SUSPENDED`; read-only                          |
| `passwordSetupRequired`   | boolean        | Stored account-lifecycle flag; read-only                                |
| `team`                    | object \| null | Current `TeamMember` Team as `{ id, name }`; `null` for a Teamless user |
| `administeredTeams`       | array          | Teams whose `adminId` is the caller, `{ id, name }`, name-ordered       |
| `editableFields`          | array          | The complete self-service write allowlist                               |
| `createdAt` / `updatedAt` | ISO date       | Stored timestamps                                                       |

### `PATCH /api/v1/profile` -> `200`

Request body (both optional, at least one meaningful change for a write):

```json
{ "name": "Avijit Dey", "designation": "Senior Operations Lead" }
```

| Property           | Validation                                             | Notes                                                                  |
| ------------------ | ------------------------------------------------------ | ---------------------------------------------------------------------- |
| `name`             | optional, string, trimmed, 1-120 characters            | Blank after trim is rejected                                           |
| `designation`      | optional, string, trimmed, <=120 characters, or `null` | `null` clears the field                                                |
| any other property | rejected with `400 VALIDATION_ERROR`                   | Includes `email`, `employeeId`, `role`, `status`, `teamId`, `password` |

An empty body or an unchanged value returns the current profile without a write
and without an Activity row.

## 3. Errors

| Status | Code                             | When                                                           |
| ------ | -------------------------------- | -------------------------------------------------------------- |
| `401`  | `AUTH_REQUIRED`                  | No session, or the session user row no longer exists           |
| `403`  | `ACCOUNT_INACTIVE`               | `status = INACTIVE`                                            |
| `403`  | `ACCOUNT_SUSPENDED`              | `status = SUSPENDED`                                           |
| `400`  | `VALIDATION_ERROR`               | Undeclared property, empty name, over-length value, wrong type |
| `404`  | `RESOURCE_NOT_FOUND` (framework) | Any `/profile/<subject>` path; no such route exists            |

All errors use the existing envelope:

```json
{
  "success": false,
  "message": "…",
  "code": "VALIDATION_ERROR",
  "details": ["…"]
}
```

## 4. Deliberately unsupported

The approved reference (`design/user_profile_page.png`) shows fields that the
database does not store. They are not invented:

- **Phone** and **Time Zone** - no column exists.
- **Teams / Active Tasks / Completed / On Time Rate** cards - derived analytics,
  owned by the Dashboard, KPI and Performance modules, not by the profile
  contract. The profile returns neither fabricated values nor a parallel
  calculation.
- **Recent Activity** - already served by `/api/v1/activity`; `PROFILE_UPDATED`
  rows are visible there to their owner.
- **Avatar upload** - `User.image` exists and Better Auth already exposes it, but
  Operix has no file-to-user linkage and no avatar lifecycle (replace, delete,
  storage cleanup). `FileAsset` is linked only to Task and Submission evidence,
  and `/auth/update-user` is disabled by the documented route inventory.
  Implementing upload would require a schema/lifecycle decision and is left to a
  separate authorized batch. Reading `image` is supported now.
- **Security / Preferences tabs** - password change is intentionally not a V1
  browser contract (`/change-password` and `/set-password` are disabled); profile
  editing is the only self-service write introduced here.

## 5. Authorization and security

- Both handlers are composition-tested over real HTTP with mocked persistence:
  unauthenticated `401`, inactive `403 ACCOUNT_INACTIVE`, suspended
  `403 ACCOUNT_SUSPENDED`, and all three active roles allowed.
- Cross-user isolation is structural: no subject parameter, and the service reads
  `viewer.userId` from the guard-resolved private session identity. `GET
/profile/<id>` returns `404`.
- Restricted properties are rejected twice: the global DTO whitelist returns
  `400` before the service, and the service rebuilds the Prisma payload from
  `name`/`designation` only. Forged `role`, `status`, `employeeId`, `email`,
  `teamId` and `password` keys never reach a write.
- No credential, session or token column is selected. Responses are serialized
  from an explicit projection, so a future password or token column cannot leak
  by accident.
- Account status, role, Team membership and employee id remain controlled by
  their existing administrator workflows. This module adds no user-management
  permission and cannot change Admin privileges or account state.
- The only audit metadata is field names (`changedFields`), added to the existing
  `sanitizeActivityMetadata` allowlist.

## 6. Migration and deployment

- Prisma schema: **unchanged**. No migration is generated or required.
- No shared Neon write and no seed. Field authorization and service behavior were
  verified with unit tests and an in-memory HTTP application.
- Integration suites that create rows were **not** run: `TEST_DATABASE_URL` and
  `OPERIX_DISPOSABLE_DATABASE_ACK` are unset and both `.env` files resolve to the
  owner's shared Neon database. Invoking the auth integration suite failed closed
  in `beforeAll` with `TEST_DATABASE_URL is required for database integration
tests`, before any Prisma client or connection was created. This is a
  verification limitation, not a schema blocker.

## 7. Files

New:

```text
src/modules/profile/profile.constant.ts
src/modules/profile/profile.interface.ts
src/modules/profile/profile.select.ts
src/modules/profile/profile.mapper.ts
src/modules/profile/profile.service.ts
src/modules/profile/profile.controller.ts
src/modules/profile/profile.module.ts
src/modules/profile/dto/update-profile.dto.ts
tests/unit/profile/profile.service.spec.ts
tests/unit/profile/update-profile.dto.spec.ts
tests/unit/profile/profile.controller.spec.ts
tests/unit/profile/profile.route.spec.ts
resource/user-profile-b1-handoff.md
```

Modified:

```text
src/app.module.ts                                  # register ProfileModule
src/shared/activity/activity-metadata.helper.ts    # PROFILE_UPDATED allowlist
README.md                                          # endpoints and module tree
resource/stage-a-handoff.md                        # section 13 additive contract
resource/stage-a-risk-signoff.md                   # residual notes
```

No CSS, no frontend and no dependency change.

## 8. Recommended frontend plan (next stage)

1. Add `profileApi.get()` / `profileApi.update()` using the existing
   `apiRequest` client and the same runtime shape validation used by `viewerApi`.
2. Render identity from `GET /profile`, not from a second copy of the session:
   name, email, avatar initials fallback, role chip, Team name (or administered
   Teams), Employee ID, designation, joined date and status.
3. Drive Edit Profile from `editableFields`; render every other field read-only.
   Submit only changed `name`/`designation`, trim on the client, and surface the
   `VALIDATION_ERROR` details.
4. Treat `image: null` as initials; do not render an avatar upload control until
   a backend avatar contract exists.
5. Omit Phone, Time Zone, metric cards and Recent Activity from the profile page
   unless separate approved contracts supply them; reuse `/activity` if the
   Recent Activity block is approved.
6. Reuse the existing `/viewer/me` viewer for authorization decisions; keep the
   profile contract as presentation data only.

## 9. Verification recorded for this batch

- Focused profile suites: 4 files / 37 tests.
- Full backend unit suite: 109 files / 1,076 tests.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm prisma:validate`,
  `pnpm build`, `git diff --check` all pass.
- In-memory HTTP checks: unauthenticated read/write, inactive and suspended
  accounts, all three active roles, restricted body properties, and absent
  subject route.
- Integration: not run; the auth suite was invoked and failed closed on the
  missing disposable database URL before connecting.
