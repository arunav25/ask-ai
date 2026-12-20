# Agent core

One chat turn runs these stages. Code is in `server/src/agent/`.

1. Context (`context.ts`). A row per conversation holds selected ids, filters, timeframe, plan revision, ids seen in results, last outputs (ids and counts only) and the pending question. Every read and write takes the conversation id. Nothing is shared across conversations.
2. Retrieval (`retrieval.ts`). A BM25 ranker over action names, descriptions and input field names. It drops emails, numbers and stop words, stems words and fixes one-letter typos. It returns at most `ASK_AI_RETRIEVAL_BUDGET` candidates. An action may declare `resolvers` (for example `ownerId` to `M48.A03`). That lookup stays in the list when the query names the argument. Actions of a pending question are pinned. This is the baseline. Improved retrieval is a later task and replaces the `Retriever` interface.
3. Planning (`planner.ts`). One `llm.complete` call returns a typed plan: `plan`, `clarify`, `answer` or `unsupported`. Steps have `id`, `actionId`, `args` and `dependsOn`. An argument may be `{"$ref": "s1.items[].id"}`. `[]` selects exactly one list element. Plain text from the model counts as an `answer`.
4. Validation (`planValidator.ts`). Runs before any handler. It rejects unknown actions, actions outside the shortlist, duplicate ids, cycles, missing dependencies, bad references (unknown step, not in `dependsOn`, unknown output path, type mismatch), args that fail the input schema, literal ids that the conversation never saw, too many steps and steps when nothing matched. Issues carry a code and a path, never user values. An invalid plan goes back to the model once (`ASK_AI_LLM_MAX_REPAIRS`). Then the turn stops with `invalid_plan` and no effect.
5. Execution (`executor.ts`). Steps run in dependency order. References resolve from earlier outputs. Only a single `read` or a single `write` runs. Anything else is `blocked` until confirmation exists. A lookup with several matches ends in `needs_input` with options. Each step ends as `succeeded`, `failed`, `skipped`, `blocked` or `needs_input`.
6. Verification. A write action may declare a `verify` hint: a read action, how to build its input and the fields that must match. After a write, the executor reads the record back. A mismatch is a failure. Without a hint the step is reported as not independently verified.
7. Idempotency (`operations.ts`). Each write has a key: conversation, action and resolved args. A repeat in the same conversation re-reads the record and reports `replayed`. If the record changed, the write runs again. A `duplicate` error, or an uncertain write, is reconciled with the hint's `findExisting` lookup. The existing record is reported as `already_existed`. Storage enforces it, because the email is unique.
8. Report (`reporter.ts`). Plain code, no model call. Text and counts come from step records. A failed or unverified step never reads as success. An unsupported request gets the model's one-line reason and no steps.
9. Trace (`trace.ts`). One record per turn in `agent_traces`: candidates and scores, selected actions, masked args, step outcomes and timings, planner calls, repairs, tokens and cost. It stores no prompts and no model reasoning. Emails are masked and phones and secrets are dropped. `GET /api/conversations/:id/traces` returns the latest 50. It has the same trust level as the conversation route, because the app has no auth yet.

Turns of one conversation run one after another (`turnLock.ts`).

## Clarification

When the model needs an essential input (J1: an email or phone), it returns `clarify` with one question and the known facts. The question and the shortlist are stored as `pending`. The next turn pins that shortlist, so a bare reply such as an email still reaches the same action.

## Mock provider scripts

Unit and integration tests build fixtures in `server/test/agent/scripts.ts`. The e2e server and `npm start` can load `ASK_AI_MOCK_SCRIPT`, a JSON list such as `server/test/agent/fixtures/e2e-script.json`. A fixture has `match` (`purpose`, `lastUserIncludes`, `lastUserNotIncludes`), `repeat`, `usage` and either a `plan` or a `text`. Messages that match nothing are echoed as before. The app has no phrase-to-action logic. Fixture plans go through the same validator and executor as real model output.

## Extension points

- Confirmation (`blocked` steps) replaces `effectAllowed`.
- Improved retrieval replaces `createLexicalRetriever`.
- A new module needs only a catalog file. Add `verify` and `resolvers` to its actions if they help.

## Reading latency and cost

```
sqlite3 data/askai.db "select json_extract(trace,'$.timings.totalMs'), json_extract(trace,'$.planner.costUsd') from agent_traces"
```

## Follow-up journeys (J2, J4, J5)

- Dates: `domain/dates.ts` gives the planner today, tomorrow, this week and last week in the workspace timezone (Monday start, half-open). The planner never computes dates.
- Eligibility: `M03.A03` takes `createdFrom`, `createdTo`, `source`, `excludeReplied`, `excludeActiveBooking`, `quietDays` and `facts`. The rules live in `domain/leadEligibility.ts`. A reply is an inbound message strictly after the first outbound one. Only a booked appointment excludes a lead. Never-contacted leads are included and reported (`POLICY.neverContacted`). `POLICY.quietDays` is the J2 default.
- Reps: `domain/assignment.ts` uses `pickRep` (least loaded, tie on id, counts the run's own assignments).
- Plan frame (`agent/planFrame.ts`, stored in the conversation context): audience, user exclusions (`exclude` in the plan), due date and the task ids of the last run. `mergeFrame` keeps exclusions, fixes one task key per lead and conversation, and in follow-up mode drops changes to tasks that are not from the run. A confirmation that waits is replaced by any later plan turn, so the old token fails with 409.
- Reversals (cancel a task, clear an owner) always wait for approval.
- The reply lists lead groups that were left out and eligible leads that stayed unassigned, with reasons from `REASON_TEXT`.
