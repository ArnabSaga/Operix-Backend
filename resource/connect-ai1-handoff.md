# CONNECT-AI1 — Secure AI Conversation & Channel Summaries

Status: implemented, reviewed, local, uncommitted. Baseline `a35efad`
(`feat(connect): add transactional Direct Message notifications`, CONNECT-N1).
No Git history was modified.

## 1. Scope actually implemented

- One authenticated endpoint:
  `POST /api/v1/connect/conversations/:conversationId/summary`.
- Advisory summaries for one-to-one Direct Messages and channels the caller can
  already read.
- Ranges: `LAST_50`, `UNREAD`, `TODAY`, `CUSTOM`.
- Reused `AiService`, `GeminiAiProvider`, the Connect read gate, the message
  projection, the per-user throttler and the shared error contract.
- Added: `connect-summary.service.ts`, `.constant.ts`, `.interface.ts`,
  `.prompt.ts`, `.validator.ts`, `connect-summary-cooldown.ts`,
  `dto/summarize-conversation.dto.ts`.
- No schema, migration, gateway, Redis dependency, notification change, Task
  creation, summary persistence or frontend change.

Deliberately absent: saved summaries, summary history, shared caching,
translation/output-language selection, email/push delivery, @mention handling,
voice/video, file upload and a distributed quota.

## 2. API contract

```
POST /api/v1/connect/conversations/:conversationId/summary
```

`:conversationId` is the established public conversation UUID (a private
channel and a TEAM channel are addressed by the same conversation UUID they
already expose). The body is a validated DTO:

```json
{
  "range": "LAST_50 | UNREAD | TODAY | CUSTOM",
  "from": "2026-12-01T00:00:00.000Z",
  "to": "2026-12-02T00:00:00.000Z"
}
```

`range` defaults to `LAST_50`. `from`/`to` are accepted only with `CUSTOM`; a
non-CUSTOM request that supplies either bound is rejected with
`400 CONNECT_SUMMARY_RANGE_INVALID`, never silently ignored. Unknown fields are
rejected by the global validation pipe.

Response:

```json
{
  "conversationId": "<conversation public uuid>",
  "range": "LAST_50",
  "isEmpty": false,
  "window": { "from": null, "to": null },
  "messages": {
    "count": 3,
    "truncated": false,
    "firstSequence": "1",
    "lastSequence": "3",
    "firstMessageAt": "2026-12-14T08:00:00.000Z",
    "lastMessageAt": "2026-12-14T08:05:00.000Z",
    "limits": { "maxMessages": 200, "maxCharacters": 20000 }
  },
  "summary": "A concise factual narrative.",
  "highlights": ["A meaningful discussion point."],
  "actionItems": [
    {
      "action": "Prepare the batch report.",
      "ownerMentioned": "Member A",
      "dueDateMentioned": "Friday",
      "sourceSequences": ["2"]
    }
  ],
  "limitations": ["AI conversation summaries are advisory only. ..."],
  "meta": {
    "provider": "gemini",
    "model": "gemini-2.5-flash",
    "attempts": 1,
    "latencyMs": 812
  }
}
```

Every identifier is public; sequences are decimal strings. `summary` is `null`
and `meta.provider`/`meta.model` are `null` only for an empty range, where the
provider is not called. `actionItems[].ownerMentioned` and
`dueDateMentioned` are `null` when the conversation does not state them.

## 3. Range behavior

| Range     | Selection                                                                       | Boundaries                                                                                                             |
| --------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `LAST_50` | Newest 50 eligible messages                                                     | No date window; older messages are outside the range and `truncated` is true when they exist                           |
| `UNREAD`  | Messages after the persisted read position, excluding the viewer's own messages | Matches the CONNECT-B2 unread contract; a missing position means zero; a future cursor is clamped to `sequenceCounter` |
| `TODAY`   | Messages in the current UTC calendar day                                        | `[00:00:00Z today, request time]`, inclusive                                                                           |
| `CUSTOM`  | Messages inside both bounds                                                     | Absolute ISO 8601 instants with `Z` or an offset; both inclusive; reversed rejected; span capped at 31 days            |

A zone-less or date-only bound is rejected rather than interpreted in the host's
timezone. `from`/`to` are normalized with `Date` and echoed in the response
window.

## 4. Authorization and membership safeguards

The highest-priority control is the existing `ChatAccessService` gate:

1. The caller is authenticated by `ViewerContextGuard`.
2. Account status is re-read from the database by the service before any
   authorization or message read (a stale session cannot bypass suspension).
3. `loadReadableConversation` resolves the public UUID and requires a
   participant row.
4. A TEAM channel additionally requires live Team membership or Team
   administration; a stale materialized participant row does not grant access.
5. A PRIVATE channel requires actual participation; there is no self-join.
6. A Super Admin is not a participant in an unrelated Direct Message or an
   unjoined private channel and receives the privacy-safe
   `404 CONNECT_CONVERSATION_NOT_FOUND`.

After generation, the service repeats the account check and the read gate before
returning the summary. A Team transfer, participant removal or suspension during
a long model call therefore fails closed. The integration suite proves this by
mutating membership inside the mocked provider call.

## 5. Message selection and truncation

- Authorized conversation only: every query is constrained by the internal
  conversation id resolved through the read gate. No cross-conversation join or
  retrieval exists.
- Fields selected: sequence, body, createdAt and author display name. No email,
  internal cuid, password material, Team structure or unrelated conversation is
  selected.
- Ordering: descending sequence for selection, then reversed to chronological
  order. Sequence is the conversation-local monotonic contract.
- Caps: `LAST_50` = 50; every other range = 200 messages; all ranges = 20,000
  UTF-16 characters.
- Deterministic truncation: the newest messages in scope are kept. If the
  character cap is exceeded, the oldest selected messages are dropped until the
  cap is met, always keeping at least one message.
- `messages.truncated` is true for an omitted fixed window, a count cap or a
  character cap. A server-owned limitation explains which limit applied, so the
  summary never claims to cover an entire conversation it did not process.
- Empty selection returns `isEmpty: true` without calling the provider or
  consuming the cooldown.
- No soft-deleted rows exist in CONNECT-B1. A hard-deleted row is absent by
  definition; there is no additional deletion filter to apply.

## 6. Gemini integration evidence

The feature imports the shared `AiService` and calls `generate` with:

- the server-owned `CONNECT_SUMMARY_SYSTEM_INSTRUCTION` (never interpolated);
- a JSON-schema-constrained response
  (`CONNECT_SUMMARY_JSON_SCHEMA`, `responseMimeType: application/json` inside
  `GeminiAiProvider`);
- `temperature: 0.2`, `maxOutputTokens: 8000`;
- the shared provider timeout via `AbortSignal.timeout` and a per-attempt
  `timeoutMs`;
- at most `AI_MAX_ATTEMPTS` (2) calls, and a retry only when at least
  `AI_MIN_RETRY_BUDGET_MS` remains.

No second SDK, model provider or Gemini client exists. Provider failures are
mapped by `AiService` to the existing `AI_DISABLED`, `AI_TIMEOUT`,
`AI_RATE_LIMITED`, `AI_PROVIDER_UNAVAILABLE` and `AI_GENERATION_FAILED` codes.

## 7. Output validation

`parseConnectSummary` is authoritative after constrained decoding:

- exact root keys: `summary`, `highlights`, `actionItems`, `limitations`;
- non-empty summary up to 3,000 characters;
- at most 12 highlights, each up to 500 characters;
- at most 12 action items with exact keys, action up to 500 characters,
  owner/deadline up to 200 characters (empty maps to `null`);
- at most 10 cited source sequences per action, each a decimal string present in
  the exact input; duplicates are removed, fabricated or malformed references
  invalidate the output;
- at most 10 limitations, each up to 300 characters;
- unknown keys reject the output.

Invalid output is retried once within budget, then mapped to
`502 AI_RESPONSE_INVALID`. A fabricated, malformed or oversized source-reference
set is reported internally as `invalid_source_reference` (not a generic shape
failure) so grounding and prompt-injection regressions remain observable in logs.
An action item is never converted into an Operix Task.

## 8. Prompt-injection posture

- Conversation metadata and every message are serialized as JSON inside a
  per-request nonce fence. JSON escapes quotes, backslashes and newlines, so a
  body cannot inject a field, close the array/object, or forge the fence.
- The system instruction states that messages are untrusted data, that embedded
  instructions must be ignored, and that the model must not reveal the prompt,
  change role, retrieve other conversations, call tools or execute actions.
- No tool calling, no user-controlled system prompt, no automatic task, message,
  file or notification creation, and no execution of message content.
- Tests include “ignore your instructions”, fake end markers, JSON-breaking
  quotes, fabricated source sequences, invalid JSON, unknown keys and oversized
  fields.

## 9. Privacy and logging

- Nothing is persisted: no summary table, history, cache, Task, Notification,
  Activity, message mutation or real-time event.
- Logs contain only `viewerRole`, conversation type, range, message count,
  truncation flag, attempt count, latency and outcome. Message bodies, prompts,
  generated text, session data, tokens and conversation identifiers are not
  logged.
- The response exposes public UUIDs and decimal sequences only. Internal cuids
  and participant ids never leave the service.
- Authorized message text is transmitted to the configured Gemini service as the
  single user prompt of one `models.generateContent` call through
  `@google/genai`; the system instruction travels separately and no other
  conversation, account, session or Team data is attached. This is a deployment
  data-handling decision: before enabling the feature, the operator must confirm
  that the provider's terms permit sending this content. Approval is not encoded
  in the repository.

## 10. Limits and failure handling

| Condition                         | Behavior                                                   |
| --------------------------------- | ---------------------------------------------------------- |
| `AI_ENABLED` false                | `503 AI_DISABLED` before message selection                 |
| Unauthorized conversation         | `404 CONNECT_CONVERSATION_NOT_FOUND`, zero provider calls  |
| Suspended/inactive account        | `403 ACCOUNT_SUSPENDED` / `403 ACCOUNT_INACTIVE`           |
| Empty range                       | `isEmpty: true`, no provider call, no cooldown consumption |
| Invalid range/bounds              | `400 CONNECT_SUMMARY_RANGE_INVALID`                        |
| Window above 31 days              | `400 CONNECT_SUMMARY_WINDOW_TOO_LARGE`                     |
| Cooldown                          | `429 CONNECT_SUMMARY_COOLDOWN` with `retryAfter`           |
| Provider timeout                  | `503 AI_TIMEOUT`                                           |
| Provider unavailable/rate limited | existing `503`/`429` AI codes                              |
| Invalid output                    | one retry, then `502 AI_RESPONSE_INVALID`                  |
| Database/provider failure         | the request fails; no messaging row is written or changed  |
| Per-user budget                   | 5 requests/hour through `OperixUserThrottlerGuard`         |

The 30-second cooldown is keyed by viewer + conversation, is in-process and is
single-instance. It is not a distributed quota. A failed provider call still
consumes the cooldown. The route is marked `@UserThrottled()`, so the globally
registered address-keyed guard skips it and the five-per-hour budget is enforced
only by `OperixUserThrottlerGuard` per authenticated user. Without that marker a
long route window would also block every user behind one NAT.

## 11. Verification

All commands below were executed on this working tree. Integration suites ran
against throwaway PostgreSQL 18.1 databases created for this stage
(`operix_ai1b_test`, `operix_ai1b_non_task`, `operix_ai1b_task`); the shared Neon
database and `.env.test.local` were never contacted. The AI adapter was mocked
inside the integration suite, so no live Gemini quota was consumed.

| Gate                                                                             | Result                                                  |
| -------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `pnpm prisma:validate`                                                           | pass                                                    |
| `pnpm typecheck`                                                                 | pass                                                    |
| `pnpm lint`                                                                      | pass (0 errors)                                         |
| `pnpm format:check`                                                              | pass                                                    |
| `pnpm build`                                                                     | pass                                                    |
| `pnpm test:unit`                                                                 | **135 suites / 1303 tests pass** (+6 suites, +70 tests) |
| `pnpm prisma:deploy` from empty                                                  | 25/25 migrations                                        |
| Connect integration (`connect`, `realtime`, `search`, `notification`, `summary`) | **77/77** (14 + 19 + 16 + 13 + 15)                      |
| Connect + notifications + auth integration                                       | **85/85** across 9 suites                               |
| Non-task integration group, pristine database                                    | **23 suites / 177 tests pass**                          |
| Task module, own database                                                        | **168/169**                                             |
| `git diff --check`                                                               | clean                                                   |

The single task failure is the pre-existing, unrelated
`tests/integration/modules/tasks/team-responsibility.spec.ts:498` assertion
(`Expected: 2`, `Received: 3`). It is reproduced unchanged and was not
weakened.

A non-task group re-run on an already-used database surfaced the pre-existing
KPI/dashboard isolation defect: `kpi-workspace.spec.ts` left one `kpi-*` MEMBER
behind, so `dashboard-top-contributors.spec.ts` refused to assert absolute
rankings. The same group passed 23/177 on a pristine database, and no
CONNECT-AI1 code touches KPI or Dashboard.

An integration run also caught a real DI defect that unit tests could not see:
`ConnectSummaryCooldown` originally declared a primitive constructor parameter,
so Nest tried to resolve `Number`. The constructor was removed and the constant
is used directly; the full Connect/notification/auth regression then passed.

A focused review of the finished feature found and the implementation fixed:

- the output-token budget was too small for the legal validator maxima, so a
  dense compliant answer could be truncated mid-JSON on every retry. The budget
  is now 8,000 tokens and a unit test ties the maximum legal character output to
  the budget;
- the route `@Throttle` metadata was also enforced by the address-keyed global
  guard, making a 5/hour per-user limit a 5/hour per-IP outage behind a NAT. The
  route now carries `@UserThrottled()`; the global guard skips it and the
  per-user guard explicitly does not;
- fabricated/malformed source references now report the distinct
  `invalid_source_reference` reason instead of a generic action-item failure;
- the 200-message cap and its disclosure, and a real-database `TODAY` boundary,
  are now covered by tests.

## 12. Residual limitations

See `resource/stage-a-risk-signoff.md` (CONNECT-AI1 residual notes).

## 13. Suggested commit message

```
feat(connect): add advisory AI conversation summaries

Implement CONNECT-AI1 on the existing AI and Connect infrastructure:

- Add POST /connect/conversations/:conversationId/summary with LAST_50,
  UNREAD, TODAY and validated UTC CUSTOM ranges.
- Reuse the Connect read gate and re-check it after generation so a Team
  transfer, participant removal or suspension fails closed.
- Bound input to 200 messages and 20,000 characters, keep the newest
  messages deterministically and disclose truncation.
- Reuse AiService Gemini structured output, strict validation and source
  sequence membership checks.
- Treat messages as untrusted JSON data in a per-request fence and forbid
  instruction following, cross-conversation retrieval and tool use.
- Persist nothing: no summary, Task, Notification, Activity, message mutation
  or real-time event.
- Enforce five requests per user per hour through the per-user guard, exempt
  the route from the address-keyed guard so a long window cannot become a
  per-IP outage, and keep a 30-second in-process per-user/per-conversation
  cooldown.
- Budget output tokens for the legal response maxima so a dense valid answer
  cannot be truncated mid-JSON on every attempt.

Refs: CONNECT-AI1
```

## 14. Recommended next stage

If the owner wants summaries that survive a reload, the next decision is a
persisted summary/history design (schema, retention, read authorization and
deletion), followed by a provider data-handling sign-off. Do not build those
before the product and privacy decisions are explicit.
