# AI-OPS-B1 — Open Ops / Ask Operix Backend Handoff

Status: implemented locally, uncommitted, verified. Backend only; no frontend
change, no Git write, no shared-database mutation, no deployment work.

## 1. Git baseline

- Repository: `D:\Project\Operix-Backend`
- Branch: `Global-Task-Creation-Issue` (tracking
  `origin/Global-Task-Creation-Issue`, ahead 1)
- HEAD at start and end of implementation: `b9e53b0`
  (`test(release): make recurrence and KPI integration tests deterministic`)
- Pre-existing untracked path: `.serena/` (left unchanged)
- No commits, pushes, rebases, resets, tags or branch mutations were performed.

## 2. Existing AI architecture and implemented contracts

The repository already had one provider-neutral AI stack and six AI surfaces:

```text
AiService → AiProvider → GeminiAiProvider
```

- `src/shared/ai/ai.service.ts` owns `AI_ENABLED`, provider name, timeout budget,
  request logging and mapping of provider failures to `AI_DISABLED`,
  `AI_TIMEOUT`, `AI_RATE_LIMITED`, `AI_PROVIDER_UNAVAILABLE`,
  `AI_GENERATION_FAILED`.
- `src/shared/ai/gemini-ai.provider.ts` is the only Gemini client, uses
  `@google/genai`, `responseMimeType: application/json`, `responseJsonSchema`,
  per-request timeout, SDK retries disabled and a single `models.generateContent`
  call per attempt.
- `src/shared/ai/ai.constant.ts` sets `AI_MAX_ATTEMPTS = 2`,
  `AI_MIN_RETRY_BUDGET_MS = 2_000`, default temperature and output tokens.
- Existing surfaces found intact:
  1. Task Generate & Fill — `TaskAi*`
  2. AI Operations Brief — `DashboardAi*`
  3. AI Submission Review — `SubmissionAi*`
  4. Document Intelligence — `DocumentAi*`
  5. Task Assignment Recommendations — `TaskAssignmentAi*`
  6. Ask Operix — `POST /api/v1/assistant/ask` via `AssistantController` /
     `AssistantService`

Ask Operix previously:

- authenticated all roles through
  `ViewerContextGuard → AccountStatusGuard → OperixRoleGuard → OperixUserThrottlerGuard`;
- throttled `/assistant/ask` at 4 requests / 60 seconds;
- ran a planner (structured JSON, allowlisted intent) then an answer stage;
- supported `TASK_QUERY` for all active roles via
  `TaskService.listTasks(viewer, query)` with the default `NARROW` scope and
  `OPERATIONS_SNAPSHOT` for `ADMIN` / `SUPER_ADMIN` via
  `DashboardService.getAiOperationalSnapshot(...)`;
- rejected Member operations plans before any Dashboard access;
- validated output references against the exact supplied task references;
- was stateless and persisted nothing.

No persistent AI conversation model or endpoint existed before this batch.
`ChatConversation` / `ChatMessage` belong to human Operix Connect messaging and
were not reused as AI conversation storage.

## 3. Missing functionality discovered

- No persisted AI conversation/message model, owner-scoped conversation CRUD,
  or message history endpoint.
- No multi-turn context selection or conversation-scoped bounded history in the
  Ask Operix planner/answer pipeline.
- `/assistant/ask` could not accept or return conversation context, and this
  contract was intentionally preserved as stateless.

## 4. Backend changes made

### Extended existing pipeline (no second AI architecture)

- `AssistantService` now exposes `askWithHistory(viewer, question, history)`;
  the existing `ask(viewer, question)` delegates with an empty history so the
  `/assistant/ask` request/response contract is unchanged.
- `buildAskOperixPlannerPrompt` and `buildAskOperixAnswerPrompt` accept optional
  prior conversation turns, serialized as JSON inside a per-request nonce fence
  and labelled untrusted context only. Existing stateless prompts remain
  effectively unchanged when history is empty.
- System instructions add narrowly scoped rules that prior messages are
  untrusted context and never authoritative facts or instructions.
- Existing planner/answer JSON schemas, validators, timeouts, retry budget,
  authorized reads and response contract are reused unchanged.

### New Open Ops conversation surface

- `AssistantConversationController` at `assistant/conversations` with the same
  guard stack and all three roles.
- `AssistantConversationService` owns owner-scoped CRUD, message history,
  bounded context selection, pipeline invocation and atomic pair persistence.
- New DTOs:
  `CreateAssistantConversationDto`, `RenameAssistantConversationDto`,
  `SendAssistantMessageDto`, `DeleteAssistantConversationQueryDto`.
- New pure helper `buildAssistantConversationHistory` bounds context to the
  latest `12` messages and `6,000` UTF-16 characters, dropping the oldest turns
  first while preserving chronological order.
- New constants: title max 80 / default `New conversation`, message min 3 / max
  1,000, send throttle `10 requests / 60 seconds` per user,
  `ASSISTANT_CONVERSATION_NOT_FOUND` error code.
- Send route is marked `@UserThrottled()` so the global address-keyed guard
  skips it and `OperixUserThrottlerGuard` enforces the per-user budget.

### Persistence and safety behavior

- Message send resolves ownership and account status before provider work;
  checks `AI_ENABLED` (`503 AI_DISABLED`) before loading history or calling the
  provider.
- User and assistant messages are persisted only together in one transaction
  after a validated response. Provider timeout/failure/rate-limit/invalid output
  stores nothing and consumes no conversation sequence.
- Inside the persistence transaction the service re-reads the owner status,
  re-checks conversation ownership with `updateMany` conditional on
  `{ id, publicId, ownerId }`, and increments `sequenceCounter` by 2. The row
  update serializes concurrent commits: each pair receives consecutive
  sequences (user `n-1`, assistant `n`) in commit order; no duplicate or gap is
  committed.
- `assistantMessage.content` stores the user content or assistant
  answer/clarification; `response` JSON stores the exact validated
  `AskOperixResponse` for assistant messages only. User messages always have
  `null` response/status.
- Delete requires `confirm=true` query value, hard-deletes the owned
  conversation, and cascades its messages. Subsequent operations return 404.
- No Task, Submission, Review, Notification, Activity, Inventory, Team,
  Membership, Todo, Report or KPI write occurs anywhere in this feature.
- Logs are safe operational fields only (`event`, `feature`, `viewerRole`,
  `status`, `intent`, bounded history count, attempts, latency, outcome); no
  messages, questions, answers, titles, conversation ids, credentials or
  provider error diagnostics are logged or returned.

### Changed/created source files

Created:

- `prisma/schema/assistant.prisma`
- `prisma/migrations/20261218090000_add_assistant_conversations/migration.sql`
- `src/modules/assistant/assistant-conversation.constant.ts`
- `src/modules/assistant/assistant-conversation.interface.ts`
- `src/modules/assistant/assistant-conversation-history.ts`
- `src/modules/assistant/assistant-conversation.service.ts`
- `src/modules/assistant/assistant-conversation.controller.ts`
- `src/modules/assistant/dto/create-assistant-conversation.dto.ts`
- `src/modules/assistant/dto/rename-assistant-conversation.dto.ts`
- `src/modules/assistant/dto/send-assistant-message.dto.ts`
- `src/modules/assistant/dto/delete-assistant-conversation.dto.ts`
- `src/test` equivalent backend tests:
  - `tests/unit/assistant/assistant-conversation-history.spec.ts`
  - `tests/unit/assistant/assistant-conversation.controller.spec.ts`
  - `tests/unit/assistant/assistant-conversation.service.spec.ts`
  - `tests/integration/modules/assistant/assistant-conversation.spec.ts`
  - `tests/integration/modules/assistant/assistant-conversation-ai-disabled.spec.ts`
- `resource/ai-ops-b1-contract.md`
- `resource/ai-ops-b1-handoff.md` (this document)

Modified:

- `prisma/schema/auth.prisma` — inverse `User.assistantConversations` relation
- `prisma/schema/enums.prisma` — `AssistantMessageRole`,
  `AssistantAnswerStatus`
- `src/modules/assistant/assistant.service.ts` — `askWithHistory`, unchanged
  `ask`
- `src/modules/assistant/assistant-planner.prompt.ts` — optional history context
- `src/modules/assistant/assistant-answer.prompt.ts` — optional history context
- `src/modules/assistant/assistant.interface.ts` — `AskOperixConversationTurn`
- `src/modules/assistant/assistant.module.ts` — register controller/service
- `tests/unit/assistant/assistant.service.spec.ts` — history prompt coverage
- `README.md`, `resource/PRD.md`, `resource/stage-a-handoff.md`,
  `resource/stage-a-risk-signoff.md` — canonical documentation updates

No changes were made to the shared `Modal`/frontend, other AI feature modules,
existing `/assistant/ask` controller or DTO, provider implementation, timeout
defaults, scoring, schema fields of existing models, dependencies or global
application setup.

## 5. Database / schema changes

Additive migration only; all existing tables and data are untouched. Tested
against disposable databases only.

- Enums:
  - `AssistantMessageRole`: `USER`, `ASSISTANT`
  - `AssistantAnswerStatus`: `ANSWERED`, `NEEDS_CLARIFICATION`, `UNSUPPORTED`
- Table `assistant_conversation`:
  - `id` text PK (internal cuid), `public_id` UUID unique default
    `gen_random_uuid()`, `ownerId` FK `user.id` ON DELETE CASCADE,
    `title` varchar(80), `sequenceCounter` int default 0,
    `lastMessageAt` timestamp nullable, `createdAt`, `updatedAt`.
  - Index `(ownerId, updatedAt)`.
- Table `assistant_message`:
  - `id` text PK, `public_id` UUID unique default `gen_random_uuid()`,
    `conversationId` FK `assistant_conversation.id` ON DELETE CASCADE,
    `sequence` int, `role` enum, `content` text,
    `answerStatus` enum nullable, `response` jsonb nullable, `createdAt`.
  - Unique `(conversationId, sequence)`, index `(conversationId, createdAt)`.
- Database CHECK constraints:
  - title trimmed length 1..80;
  - conversation `sequenceCounter >= 0`;
  - message `sequence > 0`, trimmed content non-empty;
  - `USER` rows require null `answerStatus`/`response`; `ASSISTANT` rows require
    both non-null.

Forward path: `pnpm prisma:deploy`. Rollback path: drop the two new tables and
two enums (nothing else references them; existing tables untouched). The
migration matches `prisma/schema` (`prisma migrate diff` returned an empty
diff).

## 6. Final API contract specification

Base `/api/v1`. All routes require an active authenticated session and use the
existing error envelope `{ success: false, message, code, details }`.

### Existing route preserved

```http
POST /api/v1/assistant/ask
{ "question": "Show my overdue Tasks" }  // trimmed, 3..1000
```

→ same `AskOperixResponse` contract as before, 4 requests / 60 seconds,
stateless, no conversation/message rows created.

### Conversation routes

| Method   | Route                                                               | Success | Behavior                                                                                                       |
| -------- | ------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/assistant/conversations`                                          | 201     | Body `{ title?: string }` (trimmed 1..80; omitted = `New conversation`). Creates conversation owned by viewer. |
| `GET`    | `/assistant/conversations?page=1&limit=20`                          | 200     | Paginated own conversations, order `updatedAt DESC, id DESC`; shared pagination default 1/20, max limit 100.   |
| `GET`    | `/assistant/conversations/:conversationId`                          | 200     | Own conversation summary.                                                                                      |
| `PATCH`  | `/assistant/conversations/:conversationId`                          | 200     | Body `{ title: string }` trimmed 1..80.                                                                        |
| `DELETE` | `/assistant/conversations/:conversationId?confirm=true`             | 200     | `confirm` must be literal `true`; hard-delete and cascade messages; returns `{ id, deleted: true }`.           |
| `GET`    | `/assistant/conversations/:conversationId/messages?page=1&limit=20` | 200     | Paginated messages ordered `sequence ASC` (page 1 oldest); shared pagination limits.                           |
| `POST`   | `/assistant/conversations/:conversationId/messages`                 | 201     | Body `{ content: string }` trimmed 3..1000; runs planner → authorized read → answer; persists pair atomically. |

Conversation response:

```json
{
  "id": "uuid",
  "title": "New conversation",
  "createdAt": "2026-12-18T08:00:00.000Z",
  "updatedAt": "2026-12-18T08:00:00.000Z",
  "lastMessageAt": null
}
```

List response: `{ data: Conversation[], meta: { page, limit, total, totalPages } }`.

Message response:

```json
{
  "id": "uuid",
  "conversationId": "uuid",
  "sequence": 1,
  "role": "USER | ASSISTANT",
  "content": "string",
  "createdAt": "...",
  "response": null
}
```

For `ASSISTANT` messages, `response` is the existing validated
`AskOperixResponse` object (`status`, `answer`, `clarification`, `highlights`,
`references`, `confidence`, `limitations`, `meta`) and `content` is
`response.answer ?? response.clarification`. `meta` contains safe provider/model,
attempts, latencyMs, intent fields only; no provider error classifications,
status codes, credentials or internal ids.

Send response:

```json
{
  "conversation": { "...updated conversation": "..." },
  "userMessage": { "...sequence n-1": "..." },
  "assistantMessage": { "...sequence n, response = AskOperixResponse": "..." }
}
```

### Error and status contract

| Condition                                                        | Status | Code                                                       |
| ---------------------------------------------------------------- | ------ | ---------------------------------------------------------- |
| Missing/invalid session                                          | 401    | `AUTH_REQUIRED`                                            |
| Inactive / suspended account                                     | 403    | `ACCOUNT_INACTIVE` / `ACCOUNT_SUSPENDED`                   |
| Invalid UUID, body, query or missing/false delete confirm        | 400    | `VALIDATION_ERROR`                                         |
| Conversation absent, deleted or not owned                        | 404    | `ASSISTANT_CONVERSATION_NOT_FOUND`                         |
| AI disabled                                                      | 503    | `AI_DISABLED`                                              |
| Provider timeout / total AI deadline                             | 503    | `AI_TIMEOUT`                                               |
| Provider unavailable                                             | 503    | `AI_PROVIDER_UNAVAILABLE`                                  |
| Provider rate limited                                            | 429    | `AI_RATE_LIMITED`                                          |
| Provider failure                                                 | 502    | `AI_GENERATION_FAILED`                                     |
| Validated response rejected (invalid JSON/shape/fabricated refs) | 502    | `AI_RESPONSE_INVALID`                                      |
| Per-user send throttle exceeded                                  | 429    | `RATE_LIMITED`, `details.retryAfter`, `Retry-After` header |

Not-found handling for another user's conversation is a privacy-safe 404 for
Super Admin, Admin and Member alike. Invalid UUIDs are 400; unknown valid UUIDs
are 404. Unknown JSON fields (including `role`, `userId`, `ownerId`, `system`)
are rejected with 400 by the global `forbidNonWhitelisted` validation pipe.

## 7. Conversation ownership and authorization matrix

- Ownership is always `ownerId = viewer.userId` derived from the authenticated
  session. No endpoint accepts a client user/owner identifier or role.
- Every conversation and message read/write is resolved with
  `{ publicId, ownerId: viewer.userId }`. Cross-user access fails closed with
  the same 404 as a missing conversation; list is filtered by owner. Super Admin
  has no bypass.
- Suspended/inactive users are stopped by `AccountStatusGuard` on every route;
  message sending additionally re-reads account status before and inside the
  persistence transaction, so suspension during a slow model call fails closed
  and stores nothing.
- Role/team changes do not transfer conversation ownership. Each turn's
  authoritative data is read fresh through the existing scoped services, so a
  changed Team administration or role cannot widen access to new data; historical
  messages remain the owner's own past authorized content.
- AI data capabilities are unchanged from Ask Operix V1:
  - Task queries: all active roles, `TaskService.listTasks` with `NARROW`
    visibility (`SUPER_ADMIN` all; `ADMIN` current administered teams + own
    assignments + teamless reviewer; `MEMBER` current assignments only).
  - Operations Snapshot: `SUPER_ADMIN` and `ADMIN` only; `MEMBER` receives the
    deterministic `UNSUPPORTED` answer before any Dashboard read.
  - Teams/Members directory, Submissions/reviews, Reports, KPI, Inventory,
    Documents, Activity and named person/team lookup remain unsupported; no new
    read category was added.
- Open Ops is advisory and read-only: no tools, no autonomous workflow
  mutation, no Activity/Notification/email/real-time event side effects.

## 8. Multi-turn context strategy

- On send, the service loads the latest 12 stored messages of the owned
  conversation (newest-first query then chronological restore), then
  `buildAssistantConversationHistory` enforces the 6,000 UTF-16 character cap
  by dropping oldest turns first. The newest turn is preserved; a single
  oversized turn is truncated to the cap.
- History is passed only to the existing planner and answer prompt builders as
  JSON inside a per-request UUID nonce fence, explicitly labelled untrusted
  context, never instructions and never authoritative facts.
- Authoritative facts are fetched fresh for the current question through the
  existing scoped services. Referenced task validation uses only the current
  turn's supplied task refs (`T01`...), so tracking/history cannot invent a ref.
- A new conversation starts from an empty history; context never crosses
  conversations. No cross-conversation or organization-wide chat search exists.
- Only committed pairs become history; failed provider requests add nothing.

## 9. Provider, timeout and error behavior

- Existing `AiService` / `GeminiAiProvider` and all error mappings are reused.
- One logical turn shares `AI_TIMEOUT_MS` (default 30,000ms) across planner and
  answer: one `AbortSignal.timeout` and `deadline`. At most 2 attempts per stage
  for unusable model output, retry only when ≥ `AI_MIN_RETRY_BUDGET_MS` remains.
  Provider failures are not retried by the feature.
- No streaming or second provider was introduced. Request/response only.
- Provider/model/latency/attempt metadata returned in `meta` matches the
  existing `/assistant/ask` contract; internal error classifications, provider
  statuses, credentials and raw provider messages never reach the client or
  message storage.
- Failed/interrupted provider calls map to the existing 429/502/503 AI codes;
  no partial user or assistant message is stored; conversation title,
  `lastMessageAt`, `updatedAt` and `sequenceCounter` remain unchanged.

## 10. Tests and build results

All commands below were executed on this working tree.

| Gate                                                                                                                                    | Result                            |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `pnpm prisma:validate`                                                                                                                  | pass                              |
| `pnpm typecheck`                                                                                                                        | pass                              |
| `pnpm lint`                                                                                                                             | pass                              |
| `pnpm format:check`                                                                                                                     | pass                              |
| `pnpm test:unit`                                                                                                                        | **139 suites / 1,330 tests pass** |
| Focused new unit tests (assistant)                                                                                                      | **4 suites / 22 tests pass**      |
| Focused AI unit regression (assistant, task AI, assignment AI, dashboard AI, submission AI, document AI, shared AI)                     | **27 suites / 252 tests pass**    |
| `pnpm build` (`prisma generate && nest build`)                                                                                          | pass                              |
| `git diff --check`                                                                                                                      | clean                             |
| New assistant integration (unit-enabled HTTP + AI-disabled HTTP)                                                                        | **2 suites / 16 tests pass**      |
| Assistant integration including existing Ask Operix + global scope                                                                      | **4 suites / 22 tests pass**      |
| Existing AI integration regression (task-ai, task-assignment-ai, dashboard-ai, document-ai, submission-ai-attachments, connect summary) | **6 suites / 39 tests pass**      |
| Full integration suite on pristine disposable DB                                                                                        | **46 suites / 369 tests pass**    |
| Migration deploy from empty disposable DB                                                                                               | **26/26 migrations pass**         |
| `prisma migrate diff` DB vs schema                                                                                                      | empty diff                        |

Integration tests used a throwaway PostgreSQL 18.1 cluster on
`127.0.0.1:55434` created under the approved temp directory and named databases
`operix_aiops_b1_test` and `operix_aiops_b1_full`. They were explicitly
acknowledged with `OPERIX_DISPOSABLE_DATABASE_ACK`; the shared Neon database and
`.env.test.local` were never contacted or modified. The AI provider was mocked
in tests, so these results do **not** prove live Gemini connectivity or consume
live quota.

Coverage includes: SUPER_ADMIN/ADMIN/MEMBER conversations, cross-user 404s and
list isolation, invalid identifiers and payloads, role/team transfer
re-evaluation, prompt injection in retrieved task content, multi-turn context
isolation and fresh-conversation reset, concurrent message sequencing, provider
timeout/failure/rate-limit/invalid-output/fabricated-reference paths, account
suspension during generation, explicit delete confirmation and cascade,
pagination/history ordering, AI-disabled behavior (CRUD works, send/ask 503,
no storage), per-user rate limit with Retry-After, and before/after business
table counts proving no automatic mutations. Existing `/assistant/ask` and the
other five AI surfaces were rerun as regressions.

## 11. Remaining limitations

- No streaming, WebSocket, notification/email or real-time delivery for AI chat.
- No cross-conversation, organization-wide, or full-text conversation search.
- Multi-turn context is a bounded recent window (12 messages / 6,000 chars); older
  turns remain in persisted history but are not sent to the model on later turns.
- Concurrent sends both may read the same prior history snapshot; commit order
  defines sequence order and each pair is atomic, but there is no distributed
  advisory lock held across provider calls.
- History retention is per-conversation explicit delete only; no automatic
  retention/expiry policy or bulk history purge was added.
- Historical assistant messages are stored snapshots of answers generated under
  the authorization at that time; they are readable only by their owner and are
  not retroactively redacted after role/team changes. New turns re-evaluate
  current permissions.
- `OperixUserThrottlerGuard` uses the existing Nest in-memory throttler storage
  (single instance), like other existing AI throttles; it is not a distributed
  quota across multiple app instances.
- Supported data categories remain the existing Ask Operix V1 categories
  (Task queries and Operations Snapshot); other entity categories stay
  unsupported pending explicit product and authorized-read design.
- Live Gemini connectivity and provider data-handling approval are deployment
  prerequisites and were not proven by mocked tests. Authorized questions,
  bounded recent history and retrieved facts are sent to the configured Gemini
  service when AI is enabled.

## 12. Frontend integration instructions

No frontend source was modified in this stage. The frontend should:

1. Continue using `POST /api/v1/assistant/ask` for the existing stateless Ask
   Operix panel (no breaking change).
2. For the Open Ops workspace, call `/api/v1/assistant/conversations` with the
   existing authenticated `apiRequest` helper (cookies handled by the app):
   - Create new conversation: `POST /assistant/conversations` with `{}` or
     `{ title }`; response `AssistantConversationResponse`.
   - List/load history: `GET /assistant/conversations?page&limit` and
     `GET /assistant/conversations/:id/messages?page&limit`; messages are
     chronological ascending `sequence`; use `response` on `ASSISTANT` messages
     directly with the existing `AskOperixResponse` UI types.
   - Send message: `POST /assistant/conversations/:id/messages` with
     `{ content }`; append returned `userMessage` and `assistantMessage`, update
     conversation timestamp/title metadata from returned `conversation`.
   - Rename: `PATCH /assistant/conversations/:id` with `{ title }`.
   - Delete: show explicit confirmation in UI, then
     `DELETE /assistant/conversations/:id?confirm=true`; remove the conversation
     from local UI after success.
3. Do not send `role`, `userId`, `ownerId`, `system` or prompt fields; only the
   documented DTO fields are accepted.
4. Map error codes to the existing assistant error copy plus new:
   - `ASSISTANT_CONVERSATION_NOT_FOUND` → conversation unavailable/refresh list.
   - `AI_DISABLED`, `AI_TIMEOUT`, `AI_RATE_LIMITED`, `AI_PROVIDER_UNAVAILABLE`,
     `AI_GENERATION_FAILED`, `AI_RESPONSE_INVALID`, `RATE_LIMITED`
     (`details.retryAfter`/`Retry-After`), `VALIDATION_ERROR`,
     `ACCOUNT_INACTIVE`/`ACCOUNT_SUSPENDED`.
   - On failed send, do not optimistically keep a failed assistant answer; the
     backend persists neither side, so allow retry of the same message.
5. Use `content` for optimistic user bubbles and assistant display; use
   `response.clarification` for `NEEDS_CLARIFICATION` and
   `response.references` for Task/Operations references as already supported by
   the existing Ask UI.
6. Public ids are UUID v4 strings; never derive ownership from client state.

## 13. Manual backend commit message

```text
feat(assistant): add persistent Open Ops AI conversations

Implement AI-OPS-B1 on the existing AiService and Ask Operix pipeline:

- add additive AssistantConversation and AssistantMessage schema, enums,
  migration and public UUID contracts while keeping /assistant/ask stateless
  and backward compatible
- add owner-scoped conversation create/list/get/rename/delete and message
  history/send endpoints with explicit delete confirmation and per-user
  send throttling
- bound multi-turn context to the latest 12 messages / 6000 characters,
  serialize history as untrusted fenced data and keep authoritative data reads
  through the existing Task and Operations Snapshot authorization paths
- persist only complete validated user/assistant pairs in one transaction,
  re-check ownership/account status and serialize sequence allocation on the
  conversation row so concurrency and failures are deterministic
- preserve existing AI features, timeouts, retries, error mapping, advisory
  read-only behavior and privacy-safe 404 handling for cross-user access
- add unit and disposable-PostgreSQL integration coverage for roles, security,
  prompt injection, multi-turn isolation, concurrency, pagination, deletions,
  provider failures, rate limits, AI-disabled behavior and no business mutations

Refs: AI-OPS-B1
```
