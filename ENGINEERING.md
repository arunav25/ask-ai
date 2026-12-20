# Ask AI | Engineering guide

[Product contract](PRD.md) · [Execution checklist and catalog](TODO.md)

Use these defaults to build a deployment-ready application with a reproducible local setup. The numbered product requirements take precedence. Document meaningful deviations and their effect on latency, cost and quality. Keep the design small enough for a reviewer to run and understand.

## Architecture and execution

Start with a modular Node.js application, Vue.js chat, a persistent database and a provider adapter. Prefer TypeScript and runtime schema validation. Keep business rules in domain handlers. Use deterministic code for dates, joins, permissions, arithmetic and state transitions. Choose libraries that fit the existing repository. Add infrastructure only when a measured need warrants it.

| Boundary | Responsibility | Evidence |
| --- | --- | --- |
| Chat and transport | Accept input, stream progress where supported, resume a run and display results. | A reconnect shows the same run without replaying writes. |
| Context | Store conversation ID, selected IDs, filters, timeframe, current plan revision, prior outputs and pending questions. | Two simultaneous conversations cannot cross-reference each other's records accidentally. |
| Registry | Load module descriptors, validate unique IDs and compile input/output schemas. | Startup fails on an invalid entry. A registration test needs no agent edits. |
| Retrieval | Rank modules and actions using names, descriptions and schema clues. Allow multiple modules. | Log candidate IDs, selection and misses on overlapping names. |
| Planning | Translate intent into typed steps with dependencies, conditions and references to earlier results. | Reject unknown actions, cycles and invalid references before effects. |
| Execution | Resolve references, validate arguments and permissions, confirm scope, call handlers and verify outcomes. | Every step has a terminal status or an explicit reason for waiting. |
| Reporting | Derive counts and summaries from verified outcomes. | Failure and pending counts agree with stored records and traces. |

These boundaries can share a process. Avoid a separate model call for every stage. Keep the model replaceable behind a small interface for structured outputs, usage counters, timeouts and errors.

### Registry and data

Use the original IDs in TODO.md as stable keys. One entry should contain at least the following information. This illustrative shape can be adapted to the chosen schema library.

```ts
type Action<I, O> = {
  id: string
  moduleId: string
  name: string
  description: string
  input: Schema<I>
  output: Schema<O>
  effects: Array<'read' | 'write' | 'destructive' | 'external'>
  execute: (input: I, context: ExecutionContext) => Promise<O>
}
```

Define Schema and ExecutionContext in the application. Include actor, workspace, request ID, clock and storage access in the execution context. Determine bulk scope after entity resolution, including batches composed of repeated single-record calls. Validate results at the boundary. Share mechanical CRUD helpers while keeping action-specific semantics and error cases testable.

Seed linked contacts, leads, campaign IDs, conversations, appointments, users, workloads, tasks, invoices, templates and message history. Cover every remaining module with suitable fixtures. Store stable foreign keys and actual state transitions. Simulate external delivery, payments and refunds in local records. Never contact real recipients or move funds. Separate the resettable evaluation database from normal development data. Keep state across restarts.

### Routing and planning

1. Resolve references from structured context. If a required detail cannot be inferred safely, ask one targeted question and retain the rest of the request.
2. Retrieve a small candidate set across relevant modules. Supply full schemas only for shortlisted actions. Widen the search when coverage is uncertain. Distinguish retrieval misses from unsupported capabilities.
3. Validate the plan and resolve output references as dependencies finish. Run independent reads concurrently with bounded concurrency. Serialize conflicting writes. Avoid sending entire result sets to the model when IDs and counts suffice.
4. Preview all affected records or a count with inspectable examples. Bind confirmation to actor, plan revision, affected IDs and operation. Recheck scope before committing. A changed plan requires fresh approval. Cancelled plans produce no writes.
5. Record per-item outcomes. Verify writes by reading the affected state. Summarize completed, skipped, failed and pending work with appropriate next actions.

## Business decisions to test

These defaults resolve gaps in the examples. Centralize them so a documented policy change is easy to test.

| Situation | Default behavior |
| --- | --- |
| Two Sarahs match | Offer safe disambiguating details. Wait for selection before writing. |
| Last week, this week, tomorrow | Use the workspace timezone, Monday-start calendar weeks and half-open intervals. Freeze the test clock. Advance by calendar date across daylight-saving changes. |
| No reply or appointment | Use inbound replies after the relevant outreach. Treat “never contacted” separately. Use active bookings and ignore cancelled bookings. Clarify a materially ambiguous timeframe. |
| Available reps | Check active membership, availability and workload. Break ties deterministically. With no eligible rep, leave work pending and explain why. |
| Follow-up before execution | Revise the pending plan, retain earlier exclusions, recompute counts and invalidate stale confirmation. |
| Follow-up after execution | Use task IDs from the earlier run. Update only the matching tasks. Ask before undoing assignments or cancelling out-of-scope tasks. |
| 47 of 50 writes succeed | Report 47 successes and three failures. Retry only eligible failures. Verify the successful records remain unique. |
| Draft reminder | Check prior sent reminders per customer. Render the template and use M13.A01. Assert zero sends via M13.A03 or M28.A08. |
| Invalid model output | Reject unknown IDs and invalid parameters. Allow a bounded repair attempt. Stop with a clear explanation if still invalid. |

## Recovery, security and UX

- Persist idempotency keys per logical operation and target. Reuse keys on retry and issue new keys for intentionally repeated work. Enforce uniqueness in storage. Reconcile uncertain write outcomes before retrying.
- Use transactions for dependent local writes where appropriate. Use version checks for concurrent edits. Set timeouts, retry limits and backoff for transient errors. Do not retry validation, permission or confirmation errors blindly.
- Keep credentials server-side. Provide an example environment file with placeholders. Validate inputs and enforce authorization in handlers. Treat retrieved text as data. Redact secrets and sensitive fields from traces and logs.
- Cache stable catalog metadata by version. Scope any data caches to the relevant workspace and invalidate stale entries after writes. Never reuse another user's context or confirmation.
- Provide conversation history, responsive layouts, keyboard-accessible controls, progress updates, expandable action details and structured results. Show affected counts, approve/cancel controls, clarification options and safe retry controls. Expose tool events and outcomes without private model reasoning.
- Support a clean local start and a documented Docker path if practical. A benchmark dashboard is optional. Preserve the same behavior in local and hosted environments.

## Evaluation protocol

### Predeclare targets

These are **proposed project targets**, not measured results or thresholds supplied by the brief. Record chosen targets, dataset version and revision before the first benchmark. If a target changes, retain its history and rationale.

| Metric | Proposed target |
| --- | ---: |
| Direct p95 first useful response | < 2 s |
| Direct p95 completion | < 4 s |
| Complex p95 first useful response | < 3 s |
| Complex p95 completion | < 12 s |
| Action selection accuracy | ≥ 95% |
| Parameter accuracy | ≥ 95% |
| End-to-end task success | ≥ 90% |
| Smoke-test coverage | 500/500 |
| Unconfirmed sensitive mutations | 0 |
| Reduction in cost per successful task versus baseline | ≥ 30% |

### Experiment design

- **Baseline:** use a simple lexical ranker over the full catalog with a fixed candidate budget and the same planner and executor. Keep it runnable within provider limits.
- **Improved path:** use context-aware retrieval, selective schema loading, bounded widening, safe concurrency and caching. Record which changes are enabled. Report regressions as well as gains.
- **Controls:** replay identical scenario IDs, seeds, clocks, confirmations, failure injections and expected outcomes. Reset between scenarios and preserve state within a multi-turn scenario. Record model/version, settings, pricing source and date, currency, hardware, region, concurrency, repetitions, cache policy, timeouts and revision. Separate cold and warm runs. Label mock-model checks separately from live model benchmarks.
- **Coverage:** at least 100 scenarios across all modules and seven case types. Aim for 200–250 if time allows. Include held-out paraphrases and near-misses. Keep the separate 500 handler smoke tests outside that count.

Each scenario needs an ID, modules, case type, complexity, seed, clock, timezone, turns, scripted answers, expected actions or acceptable alternatives, argument predicates, expected result, state assertions and forbidden effects. Allow equivalent step orders for independent reads. For example, test J6 with four unpaid invoices. One is 15 days late, a second is 16 days late, a third belongs to a customer already reminded this week and a fourth has a different invoice for that same reminded customer. Expect exactly one draft for the second invoice and no sends.

### Scoring and traces

| Measure | Calculation |
| --- | --- |
| Latency | Use a monotonic clock from request receipt to first substantive result, grounded progress or necessary clarification, then to the terminal response. Exclude spinners and generic acknowledgments. Report p50 and p95 for both clocks by direct and complex group, with sample sizes. |
| Multi-turn timing | Record turn latency and full workflow duration separately. Script user responses consistently. Disclose waiting time, timeouts and missing first responses. Never silently drop failures. |
| Spend | Sum all model attempts using the documented input, cached and output token rates plus API charges. Avoid double-counting cached tokens. Report calls, tokens and cost per request. Divide total spend including failures and retries by successful tasks. Mark zero-success ratios undefined. |
| Selection | Fraction of applicable scenarios with an accepted action sequence or dependency-equivalent plan, including expected no-tool decisions. |
| Parameters | Fraction of expected invocations satisfying all required argument predicates. Missing expected invocations fail. Report the denominator. |
| Task success | Fraction of scenarios passing response, output, state and forbidden-effect assertions. A correct clarification or unsupported outcome can pass when expected. Score final-state accuracy separately. |
| Improvements | Report absolute values for both paths and relative change against nonzero baselines. Report quality changes in percentage points. |

Save one structured trace per run with scenario, request and step IDs, timestamps, candidate and selected actions, sanitized parameters, revision, confirmation events, attempts, errors, usage, costs, verified state differences and assertion results. Keep the raw evidence behind summary tables. Never invent missing measurements.

## Verification standard

Run unit tests for routing, dates, schemas and policy, integration tests for tool execution and persistence, browser tests for chat journeys, and regression tests for every fixed defect. Include restart, duplicate retry, stale confirmation, concurrency and partial-failure cases. Check all catalog IDs against TODO.md. Document how to add a module and how the retrieval index, storage and evaluation suite would grow beyond 500 actions.

The catalog gate runs in CI on every pull request: `npm run catalog:check -- --strict` (50 modules, 10 distinct IDs each, no missing, duplicate or extra ID, no permissive schema) and `npm run test:smoke-actions` (all 500 handlers, per-ID report in `docs/evidence/smoke-actions/`). A handler counts as a placeholder when its output is empty, a mutating action changes no state, or different valid inputs give the same output. Exceptions need a written reason and stay under a small cap.
