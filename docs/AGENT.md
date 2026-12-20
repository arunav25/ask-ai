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

## Reminder drafts (J6)

One sentence, such as "For unpaid invoices overdue by more than 15 days, draft reminders, but skip customers who already received one this week", works without ids. The planner reads the overdue invoices (`M28.A10`, `moreThanDays` is the user's number, strictly greater) and finds the template (`M14.A03`). It then adds one `D02` step (`agent/derivedReminders.ts`) with `invoices`, `total` and `template` references and two flags, `skip.remindedThisWeek` (default on) and `skip.openTicket`. Code does the rest and counts as one planner step:

- Per customer (at most 25 invoices per run), `M13.A07` reads the sent reminders of this week (workspace time zone, Monday start) and the open reminder drafts. A customer with a sent reminder this week is skipped for all of their invoices. Drafts and last week's reminders do not count. A read that fails or is cut short skips the customer (`unverified`): nothing is drafted on a guess.
- For each remaining invoice without an open draft, `M14.A09` renders the template and `M13.A01` stores the draft. Nothing is sent: `D02` never expands to `M13.A02`, `M13.A03`, `M13.A04`, `M28.A08` or `M47.A08`.
- The conversation frame (`PlanFrame.reminders`) keeps the skip rules, which only turn on, and the ids of the drafts the run made.
- The follow-up "also skip anyone with an open support ticket" repeats the reads and sets `skip.openTicket`. Code reads `M47.A03` per customer. An open ticket is `open`, `pending` or `in_progress`. `resolved` and `closed` do not skip. A draft of this run that belongs to a ticketed customer is withdrawn with `M13.A05` (which cancels scheduled and draft emails). That step is destructive, so the turn waits for approval and the stored list is what runs. Drafts of other customers, and drafts the run did not make, are not touched. Declining changes nothing and does not record the new rule.

Tests: `server/test/agent/j6-chat.spec.ts`, `server/test/domain/reminders.spec.ts`, eval scenario E-multi-016.

## Follow-up journeys (J2, J4, J5)

- Dates: `domain/dates.ts` gives the planner today, tomorrow, this week and last week in the workspace timezone (Monday start, half-open). The planner never computes dates.
- Eligibility: `M03.A03` takes `createdFrom`, `createdTo`, `source`, `excludeReplied`, `excludeActiveBooking`, `quietDays` and `facts`. The rules live in `domain/leadEligibility.ts`. A reply is an inbound message strictly after the first outbound one. Only a booked appointment excludes a lead. Never-contacted leads are included and reported (`POLICY.neverContacted`). `POLICY.quietDays` is the J2 default.
- Reps: `domain/assignment.ts` uses `pickRep` (least loaded, tie on id, counts the run's own assignments).
- Plan frame (`agent/planFrame.ts`, stored in the conversation context): audience, user exclusions (`exclude` in the plan), due date and the task ids of the last run. `mergeFrame` keeps exclusions, fixes one task key per lead and conversation, and in follow-up mode drops changes to tasks that are not from the run. A confirmation that waits is replaced by any later plan turn, so the old token fails with 409.
- Reversals (cancel a task, clear an owner) always wait for approval.
- The reply lists lead groups that were left out and eligible leads that stayed unassigned, with reasons from `REASON_TEXT`.
- Fan-out (`D01`, `agent/derived.ts`): the planner reads the leads (`M03.A03`) and the team workload (`M49.A09`) and adds one `D01` step with `audience`, `total` and `reps` references and a task template (`title`, `dueDate`). It counts as one step against `ASK_AI_AGENT_MAX_STEPS`. Code expands it in the executor: `expandAssignment` (domain) picks the reps with `assignLeads`, and the executor adds one `M03.A05` and one linked `M06.A01` per lead. A planner never names a rep: any owner in the template is dropped. At most `POLICY.maxFanOutLeads` (25) leads are written per run. Excluded leads, leads that already have an owner and leads over the cap are left alone and reported.
- The held plan stores the expanded list, and the preview shows it (`confirmation.assignments`). Approval runs exactly that list and does not call `assignLeads` again. A lead whose rep reached the limit after the preview is skipped by `ownerGuard` and reported as `skipped_by_guard`; it is never given to another rep. Each write keeps its idempotency key, read-back and guard.
- Unassigned reasons are `no_eligible_rep`, `rep_overloaded`, `over_cap` and `skipped_by_guard` (`UNASSIGNED_REASONS` in `domain/policy.ts`). The reporter reads them from the stored decision and from skipped steps. It does not default one.

## Improved path

Five optimizations ship behind flags. All are off by default, so the baseline above is unchanged. The code is in `server/src/agent/improved/`. Every trace records the flags that were on (`trace.flags`), the widening rounds, prompt size, parallelism and cache counters.

| Flag | What it does |
| --- | --- |
| `contextRetrieval` | Reranks BM25 scores with the conversation context (modules of selected and last-seen records, pending question), the module nouns in the request and the verb class. It keeps the best actions of each module the request names, so one module cannot fill the list. Boosts are constants in `contextRetriever.ts`. There is no prompt-to-action table. |
| `selectiveSchemas` | The top `ASK_AI_FULL_SCHEMA_K` actions and pinned actions get a full schema. The rest get one line: id, name, effects and required arguments. If the model names a stub, one correction round re-sends the prompt with that action in full. It uses the existing repair budget, so calls per request do not rise. |
| `boundedWidening` | When coverage is uncertain (weak top score, two modules tied, a module named in the request has no candidate), the shortlist grows by `ASK_AI_WIDEN_ROUNDS` rounds at most (hard maximum 2). No model call is used. Each round is logged with its trigger and added ids. An unlisted action in the model's plan adds the next tranche to the correction prompt. |
| `concurrentReads` | Runs consecutive independent read steps in a pool of `ASK_AI_READ_CONCURRENCY` (max 8). A write, destructive or external step is a barrier and runs alone, in plan order. Step records, context and traces match the serial run. A failed read does not cancel its siblings. |
| `catalogCache` | Rendered schemas, stubs and the noun vocabulary are built once per registry version. It holds no workspace data. |
| `dataCache` | Caches read results for read-only actions. The key is workspace, actor, role, action and canonical args. Any write step clears its workspace, even if it fails. A read that was in flight during a write is not stored. Entries expire after `ASK_AI_CACHE_TTL_MS` and the oldest go at `ASK_AI_CACHE_MAX_ENTRIES`. A restart leaves the cache cold. Writes made by another process (seed, reset) are not seen until the entry expires. |

`ASK_AI_IMPROVED=true` turns on all six. Each `ASK_AI_OPT_*` variable overrides it. Flags come from the environment only. They are never read from an HTTP request. `agent.turn` accepts a per-call override for tests and benchmarks.

### Retrieval miss and unsupported capability

When nothing ranks above the floor after widening, and the message is the first of the conversation, the agent decides from the catalog's own vocabulary, with no keyword list:

- `retrieval_miss`: the request names a module noun and most of its words are known to the catalog. Ranking failed. The reply says so and suggests a rephrase. No model call, nothing changes.
- `unsupported`: the request has two or more content words and none is in the catalog. Same status as a model `unsupported` answer. No model call.
- Anything else (greetings, short follow-ups) goes to the planner as before.

`trace.retrievalOutcome` is `ok`, `widened`, `miss` or `unsupported`.

### Measuring

`server/test/agent/improved/improvedVsBaseline.spec.ts` replays the same near-neighbor scenarios through both paths with the mock provider and compares mean input tokens (mock estimate: characters / 4), model calls and whether the expected action reached the prompt. Run it with `ASK_AI_WRITE_EVIDENCE=<file>` to write the table. The committed result is `docs/evidence/improved-vs-baseline.md`. Every regression is listed. These numbers come from the mock provider. Live-model results belong to the benchmark tasks.

Growth: the BM25 index is one in-memory structure over all actions. Beyond about 500 actions, shard it by module and add an embedding stage for the first pass. The `ContextRetriever` interface already returns ranked candidates with a coverage signal, so the stage can change without touching the planner.

## Recovery

Failures are classified in code and retried within bounds. See [RECOVERY.md](RECOVERY.md) for the classes, the retry policy, partial-success reports, cancel, resume and the test-only fault hook.
