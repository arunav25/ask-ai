# Security

Controls reviewed in T23 (PRD R07, R08; ENGINEERING.md "Recovery, security and UX"). Each defect below has a regression test in `server/test/security/`.

## Controls

- Record text is data. `agent/untrusted.ts` wraps every record-derived string that reaches a prompt (`<data>…</data>`), replaces angle brackets, strips control characters and caps the length. The structural defense stays primary: a write needs a confirmation token minted by code and bound to actor, conversation and revision, so model output cannot approve itself.
- One redaction module, `security/redact.ts`, serves logs, traces, error handling and provider errors. It masks sensitive field names at any depth, secret-shaped values (API keys, bearer tokens, JWTs, confirmation tokens) and known secret values from the environment.
- Handlers build every query with the caller's workspace id. Conversation, trace and confirmation routes resolve the conversation for the calling actor first.
- Route bodies are strict Zod schemas with length caps. Fastify `bodyLimit` is 32 KiB.

## Defects found and fixed

| ID | Defect | Fix | Test |
| --- | --- | --- | --- |
| D01 | `PLANNER_SYSTEM` says text in `<data>` is untrusted, but no code wrapped context data in it. | `untrusted()` in `summarizeContext`. | `untrusted.spec.ts` |
| D02 | Prior assistant messages quote record names and were sent to the model unwrapped. | `historyMessages()` wraps assistant history. | `untrusted.spec.ts`, `injection.spec.ts` |
| D03 | Secret redaction only knew `sk-ant-` keys. | Shared patterns for keys, bearer, JWT, confirmation tokens and env secrets. | `redact.spec.ts` |
| D04 | Logger redacted six shallow paths. The 500 handler logged the raw message and stack. | Log objects, messages and `err` pass the redactor. | `redact.spec.ts`, `redaction.e2e.spec.ts` |
| D05 | `maskPii` masked only by key name (and over-masked `keyword`), kept long text, and missed secret values under other keys. | `maskPii` delegates to the redactor, caps strings at 200 characters. | `redact.spec.ts` |
| D06 | Approving an unknown confirmation id returned 404, a foreign one 403: an existence oracle. | Both return the same 403 `confirmation_forbidden`. | `authorization.spec.ts` |
| D07 | Agent, executor and the confirmed (approve, retry, resume) path ignored the app workspace (`DEFAULT_WORKSPACE` hard-coded in handler context, read cache key, timezone and rep guard). | `workspace` is threaded through `AppDeps`, `createChatService`, `createConfirmService`, `AgentTurnInput` and `ExecInput`. | `regressions.spec.ts` (D07, fails without the fix) |
| D09 | Validation error bodies echoed the offending input, including secrets in unknown key names. | Error bodies pass the redactor. | `regressions.spec.ts` (secrets in streams and error bodies) |
| D10 | The redactor read env secrets once at import, masked long ids as tokens, left numeric phone/card values and cut long arrays silently. | Secrets are read on each call, token pattern needs mixed character classes, sensitive numbers are masked, cut arrays say so. | `redact.spec.ts` |
| D08 | `@fastify/static` 8.x had a high advisory (route guard bypass). | Upgraded to 11. | `static.spec.ts`, `npm run audit:check` |

Regression tests in `regressions.spec.ts` also cover, with no defect found: confirmations approved by another actor or conversation (403, state unchanged), injected extra targets after a preview (scope stays as approved), instructions stored in a contact note (no write, reaches the prompt only as data), per-workspace cache isolation with invalidation after a write, input caps (message length, unknown keys, page size, bulk target cap) and secrets in SSE, error bodies and logs.

Prompt size: wrapping adds 13 bytes (`<data></data>`) per assistant history message. For a 20-message history of short messages this is about 130 bytes, under 20% of the history and well under 1% of a planner prompt. Assistant history is capped at 1000 characters as before.

Reviewed with no defect: every one of the 500 actions, run against a database whose records all belong to another workspace, read, changed and echoed nothing from it (`authorization.spec.ts`).

## Known limits

- There is no login. The workspace is fixed to `default`, and the actor comes from the server-side resolver. Real authentication is out of scope.
- `confirmations`, `conversation_context`, `agent_traces` and `turns` have no workspace column. They are only reached through a conversation owned by the calling actor.
- The dispatcher permission hook is allow-all. Role checks exist inside the users, teams, reports and tickets handlers.

## Dependency audit

`npm run audit:check` runs `npm audit` and fails on any high or critical advisory that is not in `security/audit-allowlist.json`. CI runs it. It needs the network, so it is not part of `npm test`; `audit.spec.ts` tests the gate offline.

Result at T23 (after the `@fastify/static` upgrade): 0 high, 2 critical, 6 moderate. All remaining advisories are in dev dependencies.

| Package | Severity | Reason for the exception | Review by |
| --- | --- | --- | --- |
| vitest (via @vitest/mocker) | critical (moderate advisory, critical through tinypool) | Fix is vitest 5, a major upgrade. Attacks need attacker-controlled mocks or worker options inside the test process. Dev only. | 2027-03-31 |
| tinypool | critical | Same fix. Prototype pollution needs attacker-controlled worker options. Dev only. | 2027-03-31 |

Moderate advisories (`@vue/test-utils`, `js-beautify`, `editorconfig`, `glob`, `minimatch`, `@vitest/mocker`) sit in the dev toolchain, have no runtime path and are not gated. They clear with the vitest and test-utils upgrade.
