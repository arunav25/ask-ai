# Recovery: failures, interruptions and isolation

Recovery is code. It makes no model call on any path (retry, resume, status and cancel add 0 calls and 0 tokens). Tests use the mock provider and the fault hook below.

## Failure classes

`server/src/agent/recovery/classify.ts` is the one table. The executor, the reporter and the retry route all read it.

| Class | Examples | Retried by the executor | Offered to the user |
| --- | --- | --- | --- |
| `definite` | `input_invalid`, `permission_denied`, `confirmation_required`, `unknown_action`, `output_invalid`, handler reasons such as `not_found`, `duplicate`, `invalid_state` | Never | No. The report says what to change |
| `conflict` | reason `version_conflict` (the record changed after it was read) | Never | No. Nothing is overwritten. The report says to review the current values |
| `transient` | a read error or timeout, a write error that cannot have committed | Yes, bounded | "Retry failed" |
| `uncertain` | a write error or timeout that may have committed | Only after a read shows the change is absent | "Retry failed". A write with no verify hint is marked `unconfirmed` and is not retried |

## Retry policy

`recovery/policy.ts`, settings in the README table (`ASK_AI_ACTION_TIMEOUT_MS`, `ASK_AI_ACTION_MAX_ATTEMPTS`, `ASK_AI_RETRY_BACKOFF_MS`, `ASK_AI_RETRY_BACKOFF_CAP_MS`, `ASK_AI_RUN_MAX_RETRIES`).

- At most `ASK_AI_ACTION_MAX_ATTEMPTS` attempts per step. The delay doubles each time up to the cap. There is no jitter.
- A run has a shared budget of extra attempts, so a 50-step batch cannot multiply its retries.
- Before a repeat of an uncertain write the executor reads the record. If the change is there, the step succeeds and nothing is written again.
- A timeout stops the wait. A late result is ignored. SQLite handlers are synchronous, so a timeout cannot interrupt one: it bounds waits on async handlers and on injected hangs.
- A cancel stops the sleep and the next step.
- Every repeat uses the same idempotency key (`agent_operations`, unique on conversation and key). The migration adds `step_id`, `attempts` and `error_class` to it.

## Partial success and "Retry failed"

The reporter counts steps from the step records. A 50-write batch with 3 failures reports `47 done, 3 failed`, groups the failures by reason and class, and says what to do for each group. `POST /api/confirmations/:id/retry-failed` with `{ conversationId }` then runs the failed steps whose class is `transient` or `uncertain`, plus steps that were stopped by a cancel. Failures that are not retryable are copied as they were and are not dispatched again. Finished steps replay by key: they are read back and not written. Errors: 403 for another conversation or actor (the same answer as a missing row), 409 `nothing_to_retry`, 409 `run_in_progress`.

A retry never widens the grant. It rechecks only the targets of the steps it retries.

## Ambiguity

A lookup that returns two or more records gives `needs_input` with the options. Order of execution: reads that feed other steps first, then dependent steps, then independent steps. After a step reports `needs_input`, every later write is `blocked` with "waiting for your choice". The operation log stays empty until the user answers. The next turn plans with the chosen id. Option labels are data: they are shown as text and are never put in a prompt as instructions.

Limit: a write that depends on a different, unambiguous lookup can still run before an ambiguous write in the same plan. No write that depends on the ambiguous lookup runs.

## Cancel, restart and resume

- `POST /api/conversations/:id/cancel` stops the running turn or confirmed run before its next step. Done steps stay done. The rest are `cancelled` ("Not run (stopped)") and are retryable. A write already in flight completes. The call is safe to repeat and returns `{ cancelled: false }` when nothing runs.
- After a restart, an approved confirmation without a result is an interrupted run. `GET /api/confirmations/:id/run?conversationId=` shows the steps from the operation log (`done`, `not_run`, `unknown`). It never dispatches.
- `POST /api/confirmations/:id/resume` continues it. Done steps replay by key. Resume is an explicit user action: boot never continues a run by itself.
- A finished run is stored. A second resume or approve returns the same run.

## Version conflicts

Handlers already take `expectedVersion`. A stale version gives `version_conflict`, class `conflict`: one attempt, the newer value stays, other steps in the batch are not touched. The report says "changed by someone else". Automatic re-apply is out of scope.

## Isolation

Run state, operation keys, confirmations and cancel are all keyed by conversation and actor. Using a confirmation from another conversation or actor gives `confirmation_forbidden` (403) on approve, decline, retry, resume and status. Test: `server/test/agent/recovery/isolation.spec.ts`.

## Fault injection (test only)

`recovery/faults.ts`. A `FaultPlan` matches by action id, call index and target id and applies `fail_transient`, `fail_definite`, `timeout`, `commit_then_fail` or `before` (runs code before the handler, for example to bump a version). It is passed only through `AppDeps.faults`, which only test helpers and `server/src/e2e/main.ts` set. `buildApp` throws when `faults` is set and `NODE_ENV=production`. No environment variable or HTTP request can create one. The default app exposes no hook (`units.spec.ts`).

## Batch limit

A plan has at most `ASK_AI_AGENT_MAX_STEPS` steps (max 20), so the planner cannot yet emit a 50-write plan. The 47 + 3 test seeds a held 50-step plan through `ConfirmService.prepare` and approves it over HTTP. That exercises the real confirmed path. It does not show that the planner can produce 50 steps.

## Evidence

`npx vitest run --project server server/test/agent/recovery` and `npx vitest run --project web web/test/RunCard.recovery.spec.ts`. Browser: `npx playwright test e2e/recovery.spec.ts` (1280 and 375 px, axe).

| Case | Test |
| --- | --- |
| Ambiguous Sarah, zero writes before the choice | `j7-ambiguity.spec.ts` |
| Injected failure mid-batch, 47 + 3, retry only eligible | `j7-partial.spec.ts` |
| Uncertain write, timeout, no retry of definite errors | `j7-uncertain.spec.ts` |
| Unsupported capability, unknown tool, invalid args | `j7-ambiguity.spec.ts` |
| Cancellation, restart mid-run, concurrent edit | `j7-interrupt.spec.ts` |
| Isolation | `isolation.spec.ts` |
| Classes, backoff, bounds, fault plan, production guard, migration | `units.spec.ts` |
