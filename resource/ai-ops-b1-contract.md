# AI-OPS-B1 — Open Ops Conversation Contracts (Proposed Before Implementation)

Status: proposed contract, written before implementation; implemented and
verified by AI-OPS-B1 (see `resource/ai-ops-b1-handoff.md`).
Scope: backend only. Extends the existing Ask Operix pipeline (`AssistantService`)
and shared AI stack (`AiService → AiProvider → GeminiAiProvider`). No second AI
architecture, no frontend change, no autonomous business mutation.

## 1. Base routes

All routes are under `/api/v1` and use the existing authentication guard stack:

```text
ViewerContextGuard → AccountStatusGuard → OperixRoleGuard → OperixUserThrottlerGuard
```

All roles (`SUPER_ADMIN`, `ADMIN`, `MEMBER`) may use their own conversations.
The authenticated viewer is always taken from the session. No route accepts
`userId`, `ownerId`, `role`, or system-role messages from the client; the global
validation pipe rejects unknown fields.

Existing `POST /api/v1/assistant/ask` remains unchanged and stateless.

## 2. Conversation endpoints

### 2.1 Create a conversation

```http
POST /api/v1/assistant/conversations
Content-Type: application/json

{ "title": "Overdue work review" }   // optional
```

- `title`: optional, trimmed, 1–80 characters. Omitted/empty body uses
  `"New conversation"`. Unknown fields are rejected.
- Ownership is set from `viewer.userId` on the server.
- Response `201`:

```json
{
  "id": "0f9c1b0e-3c57-4c62-9f6b-2c6f6a3d5e11",
  "title": "Overdue work review",
  "createdAt": "2026-12-18T08:00:00.000Z",
  "updatedAt": "2026-12-18T08:00:00.000Z",
  "lastMessageAt": null
}
```

### 2.2 List own conversations

```http
GET /api/v1/assistant/conversations?page=1&limit=20
```

- Pagination uses the shared `page`/`limit` contract: defaults `page=1`,
  `limit=20`, maximum `limit=100`.
- Only conversations owned by the authenticated viewer are included.
- Deterministic order: `updatedAt DESC, id DESC` (internal id only as a
  tiebreaker; never serialized).
- Response `200`:

```json
{
  "data": [
    {
      "id": "<public uuid>",
      "title": "Overdue work review",
      "createdAt": "2026-12-18T08:00:00.000Z",
      "updatedAt": "2026-12-18T08:01:00.000Z",
      "lastMessageAt": "2026-12-18T08:01:00.000Z"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

### 2.3 Read one own conversation

```http
GET /api/v1/assistant/conversations/:conversationId
```

- `:conversationId` is the public UUID v4. Malformed UUID →
  `400 VALIDATION_ERROR`.
- Missing, deleted, or owned by another account →
  `404 ASSISTANT_CONVERSATION_NOT_FOUND` (no existence disclosure; Super Admin
  has no bypass).
- Response `200`: the same conversation summary shape as above.

### 2.4 Rename a conversation

```http
PATCH /api/v1/assistant/conversations/:conversationId
Content-Type: application/json

{ "title": "December overdue review" }
```

- `title`: required, trimmed, 1–80 characters.
- Response `200`: updated conversation summary. Same not-found/validation rules.

### 2.5 Delete a conversation

```http
DELETE /api/v1/assistant/conversations/:conversationId?confirm=true
```

- Explicit confirmation is required: `confirm` must be the boolean `true`
  (missing, `false`, or malformed → `400 VALIDATION_ERROR`).
- The conversation and all its messages are hard-deleted for the owner.
- Response `200`: `{ "id": "<public uuid>", "deleted": true }`.
- Subsequent get/list-messages/rename/delete/send for that id return
  `404 ASSISTANT_CONVERSATION_NOT_FOUND`.

## 3. Message endpoints

### 3.1 Retrieve conversation history

```http
GET /api/v1/assistant/conversations/:conversationId/messages?page=1&limit=20
```

- Ownership is resolved from `:conversationId` + `viewer.userId` before any
  message query. Not owned/missing → `404 ASSISTANT_CONVERSATION_NOT_FOUND`.
- Shared pagination defaults (`page=1`, `limit=20`, max `limit=100`).
- Deterministic chronological order: `sequence ASC` (page 1 is the oldest
  page). Sequences are positive consecutive integers per conversation.
- Response `200`:

```json
{
  "data": [
    {
      "id": "<public uuid>",
      "conversationId": "<public uuid>",
      "sequence": 1,
      "role": "USER",
      "content": "Show my overdue Tasks",
      "createdAt": "2026-12-18T08:01:00.000Z",
      "response": null
    },
    {
      "id": "<public uuid>",
      "conversationId": "<public uuid>",
      "sequence": 2,
      "role": "ASSISTANT",
      "content": "Authorized Operix facts are available.",
      "createdAt": "2026-12-18T08:01:00.000Z",
      "response": {
        "status": "ANSWERED",
        "answer": "Authorized Operix facts are available.",
        "clarification": null,
        "highlights": [],
        "references": { "tasks": [], "operations": null },
        "confidence": "HIGH",
        "limitations": [],
        "meta": {
          "provider": "gemini",
          "model": "gemini-test",
          "attempts": 2,
          "latencyMs": 100,
          "intent": "TASK_QUERY"
        }
      }
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 2, "totalPages": 1 }
}
```

- For `ASSISTANT` messages, `content` is `response.answer ?? response.clarification`
  and `response` is the exact validated `AskOperixResponse` contract used by
  `/assistant/ask`. Internal provider diagnostics are never stored or returned.
- For `USER` messages, `response` is always `null`.

### 3.2 Send a message within a conversation

```http
POST /api/v1/assistant/conversations/:conversationId/messages
Content-Type: application/json

{ "content": "What about the urgent ones?" }
```

- `content`: required string, trimmed, 3–1000 characters (same bounds as the
  existing Ask Operix question). Only `content` is accepted; `role`, `userId`,
  `system`, and other fields are rejected with `400 VALIDATION_ERROR`.
- Execution order:
  1. Validate body and ownership (404 before any provider call).
  2. Re-read account status from the database.
  3. Check `AI_ENABLED` (`503 AI_DISABLED` if disabled; no storage).
  4. Load bounded owned conversation history for context.
  5. Run the existing planner → authorized read → answer pipeline with the
     shared timeout, deadline, retry budget and validators.
  6. Re-check account status; persist the user message and validated assistant
     message atomically in one transaction only on success.
- Response `201`:

```json
{
  "conversation": {
    "id": "<public uuid>",
    "title": "...",
    "createdAt": "...",
    "updatedAt": "...",
    "lastMessageAt": "..."
  },
  "userMessage": {
    "id": "<public uuid>",
    "conversationId": "<public uuid>",
    "sequence": 3,
    "role": "USER",
    "content": "...",
    "createdAt": "...",
    "response": null
  },
  "assistantMessage": {
    "id": "<public uuid>",
    "conversationId": "<public uuid>",
    "sequence": 4,
    "role": "ASSISTANT",
    "content": "...",
    "createdAt": "...",
    "response": { "...": "AskOperixResponse" }
  }
}
```

- On provider failure/timeout/rate limit/invalid output, or if the account or
  conversation becomes unavailable during generation: return the mapped error,
  persist **neither** message, and leave the conversation unchanged (no sequence
  consumed).
- Concurrent sends are committed atomically in pairs. Sequence allocation is
  serialized on the conversation row (`sequenceCounter` increment by 2 inside
  the persistence transaction), so commit order defines deterministic order and
  no duplicate or gap can be committed. A failed request never consumes a
  sequence.

## 4. Multi-turn context strategy

- History for a new turn is built from the authenticated owner's conversation
  only: most recent `12` stored messages (`USER` and `ASSISTANT`), capped at
  `6,000` UTF-16 characters. Oldest messages are dropped first; ordering is
  `sequence ASC`.
- History is serialized as JSON inside a per-request nonce fence and marked as
  untrusted context in both the planner and answer prompts. It is context for
  resolving the current question only; it is never authoritative Operix data and
  never instructions.
- Authoritative facts are still fetched fresh for every turn by the existing
  authorized read path (`TaskService.listTasks` / `DashboardService.getAiOperationalSnapshot`),
  using the viewer's current role/team scope.
- Starting a new conversation creates a fresh history boundary; no context
  crosses conversations.
- Existing `/assistant/ask` uses an empty history and produces the same response
  contract and prompts semantics as before.

## 5. Authorized data capabilities (unchanged Ask Operix V1 model)

Included because the existing authorized read path supports them:

- Task queries for any active role via `TaskService.listTasks` in the existing
  narrow/role-scoped visibility. Members only see assigned Tasks in their
  scope. Task references are validated against the supplied task references.
- Operations Snapshot for `SUPER_ADMIN` and `ADMIN` only via
  `DashboardService.getAiOperationalSnapshot`.

Explicitly unsupported and not added in this batch (no new read capability):
Teams/Members directories, Submissions/reviews, Management Reports, KPI data,
Inventory, Documents, Activity, named person/team lookup. The existing planner
instruction already rejects unsupported/named-person requests. Open Ops is
advisory and read-only: it never assigns tasks, reviews submissions, changes
membership, updates inventory, or writes business records.

## 6. Error contract

Errors use the existing global envelope:

```json
{ "success": false, "message": "...", "code": "...", "details": null }
```

| Condition                          | Status | Code                                                |
| ---------------------------------- | ------ | --------------------------------------------------- |
| Missing/invalid session            | 401    | `AUTH_REQUIRED`                                     |
| Inactive/suspended account         | 403    | `ACCOUNT_INACTIVE` / `ACCOUNT_SUSPENDED`            |
| Invalid UUID/body/query/confirm    | 400    | `VALIDATION_ERROR`                                  |
| Conversation missing or not owned  | 404    | `ASSISTANT_CONVERSATION_NOT_FOUND`                  |
| AI disabled                        | 503    | `AI_DISABLED`                                       |
| Provider timeout / total deadline  | 503    | `AI_TIMEOUT`                                        |
| Provider unavailable               | 503    | `AI_PROVIDER_UNAVAILABLE`                           |
| Provider rate limited              | 429    | `AI_RATE_LIMITED`                                   |
| Provider failure                   | 502    | `AI_GENERATION_FAILED`                              |
| Validated response rejected        | 502    | `AI_RESPONSE_INVALID`                               |
| Per-user message throttle exceeded | 429    | `RATE_LIMITED` (`retryAfter`, `Retry-After` header) |

## 7. Rate limits, timeout and failure behavior

- `POST /assistant/conversations/:conversationId/messages`:
  `10 requests / 60 seconds per authenticated user` through the existing
  `OperixUserThrottlerGuard`. Route is marked `@UserThrottled()` so the global
  address-keyed guard skips it; a per-user limit is not a per-IP outage behind
  NAT. CRUD/history routes keep the existing default throttle.
- Existing `POST /assistant/ask` (`4 requests / 60 seconds`) is untouched.
- AI timeout is the shared `AI_TIMEOUT_MS` (default 30s), one total deadline and
  `AbortSignal.timeout` shared by planner and answer stages. Semantic retry is
  at most 2 attempts per stage, only while at least `AI_MIN_RETRY_BUDGET_MS`
  (2,000ms) remains; provider errors are not retried by feature services.
- No streaming is invented; endpoints are request/response. No provider
  credentials or diagnostics reach the client or are stored in messages.
- Logs contain only safe operational fields (event, feature, viewer role,
  outcome, intent/status, attempts, latency, bounded counts). No prompts,
  questions, answers, titles, message content, conversation identifiers, tokens
  or credentials are logged.

## 8. Persistence model

Additive schema only; no existing table altered except adding the inverse
relation on `User`:

- `AssistantConversation`: internal `id`, public UUID `publicId`, `ownerId`
  (FK to `User`, cascade), `title`, `sequenceCounter` (starts 0), optional
  `lastMessageAt`, `createdAt`, `updatedAt`. Indexes on `(ownerId, updatedAt)`.
- `AssistantMessage`: internal `id`, public UUID `publicId`, `conversationId`
  (FK cascade), `sequence` (positive integer, unique per conversation), `role`
  (`USER` | `ASSISTANT`), `content`, nullable `answerStatus`
  (`ANSWERED` | `NEEDS_CLARIFICATION` | `UNSUPPORTED`) and nullable `response`
  JSON for assistant messages, `createdAt`. Unique `(conversationId, sequence)`
  and index `(conversationId, createdAt)`.
- Database CHECK constraints: title length, non-negative sequence counter,
  positive message sequence, non-empty content, and role/status/response shape
  consistency.

## 9. Out of scope for AI-OPS-B1

- Frontend Open Ops workspace implementation.
- Streaming, real-time events, WebSockets, notifications or email for AI chat.
- Cross-conversation or organization-wide AI search.
- New data retrieval categories or autonomous/tool actions.
- Distributed rate-limit storage or Redis.
- Deployment and production migration execution.
