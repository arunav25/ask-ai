# Ask AI | Implementation plan

**Claude Code entry point.** Read [PRD.md](PRD.md) and [ENGINEERING.md](ENGINEERING.md) before editing. Inspect the repository, its instructions, current work and available commands. Preserve unrelated changes. Start at the first incomplete phase, implement it, run checks and continue through all feasible phases. Use the catalog below as data, never as a prompt-to-action lookup table.

For a fresh project, set up the repository structure and document the commands you actually create. For existing code, verify behavior before checking off work. Update this file as you go. Record the test command and evidence path for each completed phase. If a credential, recording or publication step is unavailable, mark it pending and continue independent work. Keep secrets out of source control. Prepare release artifacts locally until publication is authorized.

## Phase 1 | Foundation and measurement plan

- [ ] Read R01–R14 and J1–J7. Map existing coverage, gaps and implementation choices.
- [x] Create the Node.js backend, Vue.js frontend, LLM adapter, storage, configuration validation and example environment file. Evidence: `npm run build && npm test` (server/test/config.spec.ts, app.spec.ts, llm/*.spec.ts, web/test/ChatView.spec.ts), `npm run test:e2e`.
- [x] Add install, development, build, type-check, lint, test, seed and reset commands. Verify seed/reset determinism and restart persistence. Evidence: `npm run build && npm test` (server/test/seed.spec.ts, server/test/seed-domain.spec.ts, server/test/app.spec.ts persistence test).
- [ ] Define the scenario format, trace fields, baseline, grouping rules and metric calculations. Save target values before benchmarking.
- [x] Establish separate development and evaluation state. Verify test runs cannot trigger live business operations. Evidence: `npm test` (server/test/seed-domain.spec.ts dev/eval isolation, server/test/no-live-effects.spec.ts). Handlers do not exist yet; re-verify when they land.

## Phase 2 | First working chat flow

- [x] Build registry loading, schema validation, handler dispatch, permission checks and structured errors. Evidence: `npm test` (server/test/registry.spec.ts), `npm run catalog:check`.
- [x] Complete J1 through the real chat and provider path. Test missing email, valid creation, owner assignment and duplicate retry. Evidence: `npm test` (server/test/agent/j1.spec.ts), `npm run test:e2e` (e2e/j1.spec.ts).
- [x] Show meaningful progress, actual results and a recoverable failure in the UI. Verify the new contact via a separate read. Evidence: `npm run test:e2e` (e2e/j1.spec.ts), `npm test` (server/test/agent/j1.spec.ts, executor.spec.ts for read-back mismatch and failure paths, web/test).
- [x] Implement confirmation preview, approve, decline and stale-plan handling before adding bulk operations. Evidence: `npm test` (server/test/agent/confirmation.spec.ts: approve, decline state hash, stale revision, scope drift, retry and restart replay, concurrent approve, cross-conversation and cross-actor, expiry, partial failure, dispatcher guard; server/test/confirmation-units.spec.ts: policy, targets, repo, migration 018; web/test/RunCard.spec.ts, ChatView.spec.ts), `npm run test:e2e` (e2e/confirmation.spec.ts).

## Phase 3 | Complete the catalog

- [ ] Load all entries listed below. Give each action a description, input/output schemas, effect classification and handler.
- [ ] Seed linked records for every domain. Exercise each action against valid state, checking typed results or state changes. Include validation and failure tests.
- [x] Confirm all 50 modules contain exactly 10 distinct IDs each. Fail CI on missing, duplicate or extra IDs, dummy handlers or missing tests. Evidence: `npm run catalog:check -- --strict`, `npm test` (server/test/catalogCheck.spec.ts, server/test/smoke/*.spec.ts, server/test/ci-workflow.spec.ts), `npm run test:smoke-actions` → docs/evidence/smoke-actions/report.md (500/500 pass, 0 placeholders).
- [ ] Demonstrate new registration without modifying core agent code, using a test-only extension outside the shipped catalog. Evidence: `npm test` (registry.spec.ts, fixture server/test/fixtures/extension/M99.ts).

## Phase 4 | Multi-turn planning and execution

- [ ] Implement candidate retrieval, entity resolution, focused clarification, dependency validation and context retention. Partly done in T06: baseline retrieval, focused clarification, dependency validation and context retention (`npm test`: server/test/agent/retrieval.spec.ts, planValidator.spec.ts, agent.spec.ts, executor.spec.ts). Entity resolution beyond the owner lookup is still open. T17 adds the context-aware retriever, coverage signal, bounded widening and miss versus unsupported (`npm test`: server/test/agent/improved/units.spec.ts, improvedPath.spec.ts, improvedVsBaseline.spec.ts, nearNeighbor.spec.ts); the item stays open because of entity resolution.
- [x] Complete J2–J4. J3 is done at the backend level with the mock provider (`npm test -- -t J3`, server/test/agent/j3.spec.ts). J2 and J4 pass with the mock provider: `npx vitest run server/test/agent/followups.spec.ts server/test/domain/followup-domain.spec.ts` (reply direction, booking exclusions, eligible reps, same-run load, linked tasks, unassigned report with reasons, one clarification, vague timeframes such as "recently" caught in code, rep eligibility enforced in code before every owner write, J2 decline and cross-conversation approval refused). J4 rep choice is now made in code: a `D01` fan-out step expands into per-lead assignment and linked task writes with `assignLeads` (least loaded, id tie-break, same-run load), up to 25 leads per confirmed run, the 26th reported as over the cap, the preview showing the exact list that approval runs, and every unassigned lead carrying its true reason. Evidence: `npx vitest run server/test/agent/followups.spec.ts server/test/domain/followup-domain.spec.ts server/test/agent/fanout.spec.ts server/test/domain/assignment-expand.spec.ts`. Browser E2E for these journeys is not added; the journeys are tested at the HTTP level only.
- [x] Complete J5 before and after execution. Verified in `npx vitest run server/test/agent/followups.spec.ts server/test/agent/planFrame.spec.ts`: workspace-timezone dates in the planner prompt, kept exclusions, revised confirmation with the old token rejected, stable task keys (no duplicates), post-run updates limited to the run's tasks, and reversals that ask first.
- [x] Complete J6. Verify the strict 15-day boundary, customer-level reminder history, rendered email content and unsent draft state. Partly done in T08: the data and handler part (M28.A10 → M13.A07 → M14.A09 → M13.A01, strict 15-day boundary, customer-level history, rendered content, unsent drafts, no M13.A03 or M28.A08 send) passes: `npm test -- j6-comms` (server/test/catalog/comms/j6-comms.spec.ts). The chat path (T32) passes with the mock planner: `npx vitest run --project server server/test/agent/j6-chat.spec.ts server/test/domain/reminders.spec.ts server/test/catalog/comms/j6-comms.spec.ts` (the one J6 sentence with no ids: a derived `D02` step reads each customer's history and tickets and decides in code; drafts only, rendered content, no send action; the follow-up "also skip anyone with an open support ticket" withdraws the run's draft of a ticketed customer after approval, creates no duplicate and survives a replay) and eval scenario E-multi-016 in `npm run eval -- --provider mock` (169/169). Limit: a draft is withdrawn with M13.A05, which now also cancels drafts (destructive, confirmed).
- [x] Complete J7. Exercise unknown tools, invalid arguments, no available reps, unsupported goals, cancellation and partial success. Done in T16, see docs/RECOVERY.md. Evidence: `npx vitest run --project server server/test/agent/recovery` (ambiguous Sarah with zero writes before the choice, unknown tool, invalid arguments, unsupported goal, cancellation, 47 + 3 partial success) and `npx playwright test e2e/recovery.spec.ts`. No available reps: `npx vitest run server/test/agent/followups.spec.ts` (unassigned report with reasons). Limit: the 50-write batch is a seeded held plan, not a planner-made one.
- [x] Test timeouts, bounded retries, idempotency, conflicting edits, conversation isolation and recovery after interruption. Done in T16, see docs/RECOVERY.md. Evidence: `npx vitest run --project server server/test/agent/recovery` (`units.spec.ts` bounds and backoff, `j7-uncertain.spec.ts` timeout and read-back reconcile, `j7-partial.spec.ts` unique keys, `j7-interrupt.spec.ts` version conflict and restart resume, `isolation.spec.ts`).
- [x] Add history, streamed progress where supported, inspectable action details, result tables, clarification controls, keyboard navigation and responsive layouts. Done in T18, see docs/UI.md. Evidence: `npm test` (server/test/chat-ui.spec.ts, web/test/{ChatView,RunCard,useChat,sse,ConversationList}.spec.ts) and `npm run test:e2e` (e2e/{chat-stream,retry,history,keyboard,a11y,layout,decline,stream-approve}.spec.ts at 1280 and 375 px, axe, console guard). Clarification option buttons are covered by component tests only: no mock scenario produces options in the browser.

## Phase 5 | Evaluation and comparison

- [ ] Run unit, integration, regression and browser tests. Run the separate 500-handler smoke suite and save results by ID. Smoke part done: `npm run test:smoke-actions` → docs/evidence/smoke-actions/report.{json,md} (500/500). Browser part done in T22: `npm run test:e2e` (J1–J7, refresh persistence, empty states, loading, mobile, keyboard, console and failed-request guard; state read after every mutation), see docs/evidence/browser-qa.md. Regression run stays open.
- [x] Build at least 100 reproducible cases across all 50 modules and seven categories. Aim for 200–250 after full required coverage. Validate coverage programmatically. Done in T20 (168 scenarios, 30 held-out), see docs/EVAL.md. Evidence: `npm run eval:coverage` and `npx vitest run --project server server/test/eval/coverage.spec.ts`, report in docs/evidence/eval/coverage.md. The 200–250 aim stays open.
- [x] Add expected outputs, permitted actions, parameter checks, final-state assertions and forbidden side effects. Verify the runner detects an intentionally wrong result. Done in T20. Evidence: `npm run eval -- --provider mock` (docs/evidence/eval/summary.md, 168/168 pass) and `npx vitest run --project server server/test/eval` (runner.spec.ts seeded wrong results, forbidden effects, state reset, unmeasured marking; dataset.spec.ts whole dataset). `npm run eval -- --seed-wrong` exits 1 by design.
- [x] Check the target record predates benchmarking. Run baseline and improved paths against identical cases and conditions. Save traces and failures. Done in T21 (mock only; live unmeasured). Evidence: `docs/benchmarks/targets.json` committed before any result (`npx vitest run --project server server/test/bench/targets.spec.ts` checks git order), `npm run bench -- --provider mock --out docs/evidence/bench --publish`, traces in docs/evidence/bench/traces/, failures in docs/evidence/bench/report.md.
- [x] Live runner for `npm run bench` and `npm run eval` (T30): gated by `--provider gemini|openai|anthropic`, `--budget-usd` and `ASK_AI_BENCH_LIVE_AUTHORIZED=yes`; budget stop, 429 backoff, daily-quota stop, `--max-rpm`, `--resume`, `--subset smoke`, infra-failure accounting, output in `docs/evidence/bench-live/<label>/`. Tested with an injected fake provider only; no live benchmark has been run, so the live items below stay open. Evidence: `npx vitest run --project server server/test/bench-live`, docs/BENCHMARKS.md (Live runs).
- [ ] Report direct and complex p50/p95 for first useful response and completion, including sample sizes and timeout counts. Mock part done in T21 (mock compute only, no model time): docs/evidence/bench/report.md. Live values stay unmeasured, so this stays open.
- [ ] Report tokens, calls, retries, model/API cost per request and per successful task. Document pricing, model, cache and test setup. Mock part done in T21 (mock-derived tokens and cost estimate): docs/evidence/bench/report.md. Live cost stays unmeasured, so this stays open.
- [x] Report selection, parameter, final-state and task success rates. Discuss trade-offs, missed targets, failures and remaining limitations. Done in T21 (mock only; live unmeasured). Evidence: docs/evidence/bench/report.md and docs/BENCHMARKS.md; `npx vitest run --project server server/test/bench`.

## Phase 6 | Delivery

- [x] Verify clean checkout, environment setup, startup, reset, tests, evaluations and benchmark reproduction. Document exact commands and optional Docker setup. Evidence: `npm run verify:clean`, [docs/evidence/clean-checkout.md](docs/evidence/clean-checkout.md). Docker is documented as not provided (docs/DEPLOYMENT.md).
- [x] Finish every README topic in R12. Include a registration example, architecture diagram or explanation, and links to evidence. Evidence: README section R12 topic index, `npm run docs:check`, `server/test/docs/`.
- [ ] Prepare a 2–5 minute recording. Suggested four-minute sequence below. Use real results.
  - [x] Script and checklist prepared (not the recording): `docs/DEMO.md`, replayed on the mock provider by `npm run demo:check`; reset with `npm run demo:reset`; consistency tests in `server/test/demo/`. Segment 6 quotes mock figures from `docs/evidence/bench/report.json`; live results stay unmeasured.
  - [x] The recording itself: `npm run demo:record` drives the six segments with captions and writes `demo-out/ask-ai-demo.webm` (4:15 measured, 2:00–5:00 enforced). Smoke in CI: `npm run demo:record -- --smoke`. See `docs/DEMO.md`.
- [ ] Package the repository, README, demo video, evaluation dataset, runner, benchmark report and sanitized traces. Confirm access to the final GitHub repository and video before marking submission complete. Audit (docs/AUDIT.md): dataset, runner, benchmark report and traces are present; the video is missing and the repository is private, so access is unconfirmed.
- [x] Review R01–R14 against evidence. Report outstanding work, failed checks, unmeasured values and optional items separately. Evidence: [docs/AUDIT.md](docs/AUDIT.md), [docs/evidence/audit/commands.txt](docs/evidence/audit/commands.txt). R13 and R14 are outstanding; the audit found 3 improved-path regressions in the mock benchmark.

| Demo time | Show |
| --- | --- |
| 0:00–0:30 | Create a contact and verify the stored record. |
| 0:30–1:00 | Interpret an indirect follow-up goal and resolve missing scope. |
| 1:00–2:10 | Run J4 across at least three modules. Show exclusions, confirmation and results. |
| 2:10–2:45 | Apply J5 and verify the intended tasks changed once. |
| 2:45–3:15 | Resolve an ambiguous contact or recover from a tool failure. |
| 3:15–4:00 | Compare latency, cost and quality with the baseline. Show one limitation. |

## Evidence index

Replace each pending entry with actual commands, test names, trace IDs or artifact links. Keep the evidence accessible from the README.

| Product IDs | Required evidence | Status |
| --- | --- | --- |
| R01–R03 | Chat smoke test, registry manifest, seed/reset and handler reports | Verified. `npm run verify:clean` (start-server, health, chat, seed, reset, reseed-hash), `npm run catalog:check -- --strict`, server/test/agent/j1.spec.ts, server/test/registry.spec.ts, server/test/seed.spec.ts, `npm run test:smoke-actions` (500/500). See docs/AUDIT.md. |
| R04–R06 | Routing, context and cross-module tests for J1–J6 | Verified (mock planner). server/test/agent/retrieval.spec.ts, followups.spec.ts, fanout.spec.ts, j3.spec.ts, `npm run eval -- --provider mock` (168/168). See docs/AUDIT.md. |
| R07–R08 | Confirmation, cancellation, progress, failure and unsupported traces | Confirmation, decline, stale, drift, retry and partial failure covered: `npm test` (server/test/agent/confirmation.spec.ts), `npm run test:e2e` (e2e/confirmation.spec.ts). Unsupported requests: `npm run eval -- --provider mock` (category unsupported 13/13), server/test/agent/recovery/. Verified per docs/AUDIT.md. |
| R09–R10 | Coverage, predeclared targets, comparable runs and benchmark report | R09 verified: docs/evidence/eval/coverage.md, docs/evidence/smoke-actions/report.md, traces in docs/evidence/eval/traces/. R10 verified on mock, live unmeasured: docs/benchmarks/targets.json, docs/evidence/bench/report.md. Failed: 3 improved-path regressions (E-multi-005, -006, -013). See docs/AUDIT.md. |
| R11–R12 | Clean-checkout verification and complete README | Verified. `npm run verify:clean` passed (docs/evidence/clean-checkout.md, docs/evidence/audit/commands.txt), `npm run docs:check`, README R12 topic index. |
| R13–R14 | Video, repository and accessible submission artifacts | Outstanding. No demo video in the repository, and the repository is private, so reviewer access is unconfirmed. A person must record and confirm. See docs/AUDIT.md. |

## Action catalog

M01 to M10 evidence: `npm test -- server/test/catalog` (smoke and invalid-input test per ID, titled `Mxx.Axx smoke` / `Mxx.Axx invalid`) and `npm run catalog:check`.

Each checkbox requires a registered schema pair, working handler, appropriate confirmation policy and a passing smoke test for that ID. A generated registry entry alone is insufficient.

### M01 · Contacts

Manage people and their CRM profiles.

- [x] M01.A01 Create contact
- [x] M01.A02 Get contact details
- [x] M01.A03 Search contacts
- [x] M01.A04 Update contact details
- [x] M01.A05 Archive contact
- [x] M01.A06 Merge duplicate contacts
- [x] M01.A07 Assign contact owner
- [x] M01.A08 Set communication preferences
- [x] M01.A09 Add contact relationship
- [x] M01.A10 View contact activity timeline

### M02 · Companies

Manage business accounts and linked contacts.

- [x] M02.A01 Create company
- [x] M02.A02 Get company details
- [x] M02.A03 Search companies
- [x] M02.A04 Update company details
- [x] M02.A05 Archive company
- [x] M02.A06 Link contact to company
- [x] M02.A07 Unlink contact from company
- [x] M02.A08 Assign account manager
- [x] M02.A09 Merge duplicate companies
- [x] M02.A10 List company contacts

### M03 · Leads

Capture, qualify, and route prospective customers.

- [x] M03.A01 Create lead
- [x] M03.A02 Get lead details
- [x] M03.A03 Search leads
- [x] M03.A04 Update lead details
- [x] M03.A05 Assign lead owner
- [x] M03.A06 Set lead source
- [x] M03.A07 Record qualification answers
- [x] M03.A08 Update lead score
- [x] M03.A09 Disqualify lead with reason
- [x] M03.A10 Convert lead to opportunity

### M04 · Opportunities

Track individual deals through the sales process.

- [x] M04.A01 Create opportunity
- [x] M04.A02 Get opportunity details
- [x] M04.A03 Search opportunities
- [x] M04.A04 Update opportunity value
- [x] M04.A05 Move opportunity to stage
- [x] M04.A06 Assign opportunity owner
- [x] M04.A07 Set expected close date
- [x] M04.A08 Mark opportunity won
- [x] M04.A09 Mark opportunity lost
- [x] M04.A10 Reopen closed opportunity

### M05 · Pipelines

Configure the stages and rules for sales pipelines.

- [x] M05.A01 Create pipeline
- [x] M05.A02 Get pipeline configuration
- [x] M05.A03 List pipelines
- [x] M05.A04 Rename pipeline
- [x] M05.A05 Archive pipeline
- [x] M05.A06 Add pipeline stage
- [x] M05.A07 Rename pipeline stage
- [x] M05.A08 Reorder pipeline stages
- [x] M05.A09 Remove empty pipeline stage
- [x] M05.A10 Set stage win probability

### M06 · Tasks

Organize work, deadlines, and assignments.

- [x] M06.A01 Create task
- [x] M06.A02 Get task details
- [x] M06.A03 Search tasks
- [x] M06.A04 Update task description
- [x] M06.A05 Assign task owner
- [x] M06.A06 Set task due date
- [x] M06.A07 Set task priority
- [x] M06.A08 Mark task complete
- [x] M06.A09 Reopen task
- [x] M06.A10 Cancel task

### M07 · Notes

Attach contextual notes to business records.

- [x] M07.A01 Create note
- [x] M07.A02 Get note
- [x] M07.A03 Search notes
- [x] M07.A04 Update note
- [x] M07.A05 Delete note
- [x] M07.A06 Attach note to record
- [x] M07.A07 Detach note from record
- [x] M07.A08 Pin note
- [x] M07.A09 Unpin note
- [x] M07.A10 View note revision history

### M08 · Tags

Maintain labels and apply them to records.

- [x] M08.A01 Create tag
- [x] M08.A02 List tags
- [x] M08.A03 Rename tag
- [x] M08.A04 Set tag color
- [x] M08.A05 Delete unused tag
- [x] M08.A06 Apply tag to record
- [x] M08.A07 Remove tag from record
- [x] M08.A08 List records with tag
- [x] M08.A09 Merge tags
- [x] M08.A10 View tag usage counts

### M09 · Smart Lists

Define dynamic audiences using saved filters.

- [x] M09.A01 Create smart list
- [x] M09.A02 Get smart list definition
- [x] M09.A03 List smart lists
- [x] M09.A04 Rename smart list
- [x] M09.A05 Update filter rules
- [x] M09.A06 Preview matching records
- [x] M09.A07 Count matching records
- [x] M09.A08 Export matching records
- [x] M09.A09 Duplicate smart list
- [x] M09.A10 Delete smart list

### M10 · Custom Fields

Extend record schemas with typed business data.

- [x] M10.A01 Create custom field
- [x] M10.A02 Get field definition
- [x] M10.A03 List fields for module
- [x] M10.A04 Rename field label
- [x] M10.A05 Update field help text
- [x] M10.A06 Set field validation rules
- [x] M10.A07 Add dropdown option
- [x] M10.A08 Retire dropdown option
- [x] M10.A09 Set record field value
- [x] M10.A10 Archive custom field

### M11 · Conversations

Manage conversation threads across channels.

Evidence: `npm test -- m11` (server/test/catalog/m11.spec.ts), `npm run catalog:check`; shared: `npm test -- comms` (units, seed, effects, J6).

- [x] M11.A01 Get conversation
- [x] M11.A02 Search conversations
- [x] M11.A03 Assign conversation owner
- [x] M11.A04 Mark conversation read
- [x] M11.A05 Mark conversation unread
- [x] M11.A06 Close conversation
- [x] M11.A07 Reopen conversation
- [x] M11.A08 Add internal comment
- [x] M11.A09 Summarize conversation history
- [x] M11.A10 List unanswered conversations

### M12 · SMS

Prepare, send, and track text messages.

Evidence: `npm test -- m12` (server/test/catalog/m12.spec.ts), `npm run catalog:check`; shared: `npm test -- comms` (units, seed, effects, J6).

- [x] M12.A01 Draft SMS
- [x] M12.A02 Preview SMS segmentation
- [x] M12.A03 Send SMS
- [x] M12.A04 Schedule SMS
- [x] M12.A05 Cancel scheduled SMS
- [x] M12.A06 Get SMS details
- [x] M12.A07 Search SMS messages
- [x] M12.A08 Get SMS delivery status
- [x] M12.A09 Receive simulated inbound SMS
- [x] M12.A10 Record SMS opt-out

### M13 · Email

Prepare, send, and track email messages.

Evidence: `npm test -- m13` (server/test/catalog/m13.spec.ts), `npm run catalog:check`; shared: `npm test -- comms` (units, seed, effects, J6).

- [x] M13.A01 Draft email
- [x] M13.A02 Preview email
- [x] M13.A03 Send email
- [x] M13.A04 Schedule email
- [x] M13.A05 Cancel scheduled email
- [x] M13.A06 Get email details
- [x] M13.A07 Search email messages
- [x] M13.A08 Get email delivery status
- [x] M13.A09 Receive simulated inbound email
- [x] M13.A10 Record email unsubscribe

### M14 · Message Templates

Manage reusable email and SMS content.

Evidence: `npm test -- m14` (server/test/catalog/m14.spec.ts), `npm run catalog:check`; shared: `npm test -- comms` (units, seed, effects, J6).

- [x] M14.A01 Create message template
- [x] M14.A02 Get template
- [x] M14.A03 Search templates
- [x] M14.A04 Update template content
- [x] M14.A05 Archive template
- [x] M14.A06 Duplicate template
- [x] M14.A07 Define template variables
- [x] M14.A08 Validate template variables
- [x] M14.A09 Render template with sample data
- [x] M14.A10 Restore template version

### M15 · Campaigns

Coordinate audience-based outreach campaigns.

Evidence: `npm test -- -t M15` (server/test/catalog/m15.spec.ts, cross.spec.ts, seed-automation.spec.ts), `npm run catalog:check`.

- [x] M15.A01 Create campaign
- [x] M15.A02 Get campaign details
- [x] M15.A03 List campaigns
- [x] M15.A04 Set campaign audience
- [x] M15.A05 Add campaign message step
- [x] M15.A06 Set campaign schedule
- [x] M15.A07 Launch campaign
- [x] M15.A08 Pause campaign
- [x] M15.A09 Resume campaign
- [x] M15.A10 Get campaign performance

### M16 · Workflows

Build and operate multi-step automations.

Evidence: `npm test -- -t M16` (server/test/catalog/m16.spec.ts, cross.spec.ts, seed-automation.spec.ts), `npm run catalog:check`.

- [x] M16.A01 Create workflow
- [x] M16.A02 Get workflow definition
- [x] M16.A03 List workflows
- [x] M16.A04 Add workflow step
- [x] M16.A05 Update workflow step
- [x] M16.A06 Remove workflow step
- [x] M16.A07 Validate workflow
- [x] M16.A08 Publish workflow
- [x] M16.A09 Pause workflow
- [x] M16.A10 Get workflow execution history

### M17 · Event Triggers

Connect incoming events to workflow execution.

Evidence: `npm test -- -t M17` (server/test/catalog/m17.spec.ts, cross.spec.ts, seed-automation.spec.ts), `npm run catalog:check`.

- [x] M17.A01 Create event trigger
- [x] M17.A02 Get trigger configuration
- [x] M17.A03 List event triggers
- [x] M17.A04 Set trigger event type
- [x] M17.A05 Update trigger conditions
- [x] M17.A06 Bind trigger to workflow
- [x] M17.A07 Enable trigger
- [x] M17.A08 Disable trigger
- [x] M17.A09 Test trigger with sample event
- [x] M17.A10 Get trigger firing history

### M18 · Forms

Capture structured input through reusable forms.

Evidence: `npm test -- -t M18` (server/test/catalog/m18.spec.ts, cross.spec.ts, seed-automation.spec.ts), `npm run catalog:check`.

- [x] M18.A01 Create form
- [x] M18.A02 Get form definition
- [x] M18.A03 List forms
- [x] M18.A04 Add form field
- [x] M18.A05 Update form field
- [x] M18.A06 Reorder form fields
- [x] M18.A07 Set form validation rules
- [x] M18.A08 Publish form
- [x] M18.A09 Submit simulated form response
- [x] M18.A10 List form submissions

### M19 · Surveys

Collect feedback with branching questionnaires.

Evidence: `npm test -- -t M19` (server/test/catalog/m19.spec.ts, cross.spec.ts, seed-automation.spec.ts), `npm run catalog:check`.

- [x] M19.A01 Create survey
- [x] M19.A02 Get survey definition
- [x] M19.A03 List surveys
- [x] M19.A04 Add survey question
- [x] M19.A05 Update survey question
- [x] M19.A06 Set question branching rules
- [x] M19.A07 Publish survey
- [x] M19.A08 Close survey
- [x] M19.A09 Submit simulated survey response
- [x] M19.A10 Get survey response summary

### M20 · Calendars

Configure calendars used for appointment booking.

Evidence: `npm test -- -t M20` (server/test/catalog/m20.spec.ts, scheduling-cross.spec.ts, seed-batchD.spec.ts, migration019.spec.ts), `npm run catalog:check`.

- [x] M20.A01 Create calendar
- [x] M20.A02 Get calendar settings
- [x] M20.A03 List calendars
- [x] M20.A04 Update calendar details
- [x] M20.A05 Set calendar timezone
- [x] M20.A06 Assign calendar host
- [x] M20.A07 Set appointment duration
- [x] M20.A08 Set booking buffer
- [x] M20.A09 Set calendar visibility
- [x] M20.A10 Archive calendar

### M21 · Appointments

Manage booked meetings and their outcomes.

Evidence: `npm test -- -t M21` (server/test/catalog/m21.spec.ts, scheduling-cross.spec.ts, scheduling-units.spec.ts), `npm run catalog:check`.

- [x] M21.A01 Create appointment
- [x] M21.A02 Get appointment details
- [x] M21.A03 Search appointments
- [x] M21.A04 Reschedule appointment
- [x] M21.A05 Cancel appointment
- [x] M21.A06 Assign appointment host
- [x] M21.A07 Add appointment attendee
- [x] M21.A08 Remove appointment attendee
- [x] M21.A09 Mark attendee no-show
- [x] M21.A10 Mark appointment completed

### M22 · Availability

Manage bookable time and scheduling constraints.

Evidence: `npm test -- -t M22` (server/test/catalog/m22.spec.ts, scheduling-units.spec.ts DST and frozen clock, scheduling-cross.spec.ts), `npm run catalog:check`.

- [x] M22.A01 Set weekly working hours
- [x] M22.A02 Get weekly working hours
- [x] M22.A03 Add date-specific availability
- [x] M22.A04 Remove date-specific availability
- [x] M22.A05 Block time range
- [x] M22.A06 Remove time block
- [x] M22.A07 Set minimum booking notice
- [x] M22.A08 Set maximum booking horizon
- [x] M22.A09 Find available slots
- [x] M22.A10 Check scheduling conflicts

### M23 · Booking Pages

Configure the public booking experience.

Evidence: `npm test -- -t M23` (server/test/catalog/m23.spec.ts, scheduling-cross.spec.ts), `npm run catalog:check`.

- [x] M23.A01 Create booking page
- [x] M23.A02 Get booking page
- [x] M23.A03 List booking pages
- [x] M23.A04 Update booking page content
- [x] M23.A05 Link calendar to booking page
- [x] M23.A06 Set booking intake fields
- [x] M23.A07 Set booking confirmation message
- [x] M23.A08 Set booking redirect URL
- [x] M23.A09 Publish booking page
- [x] M23.A10 Unpublish booking page

### M24 · Events

Manage group sessions and registrations.

Evidence: `npm test -- -t M24` (server/test/catalog/m24.spec.ts, scheduling-cross.spec.ts), `npm run catalog:check`.

- [x] M24.A01 Create event
- [x] M24.A02 Get event details
- [x] M24.A03 Search events
- [x] M24.A04 Update event details
- [x] M24.A05 Set event capacity
- [x] M24.A06 Register attendee
- [x] M24.A07 Cancel attendee registration
- [x] M24.A08 Add attendee to waitlist
- [x] M24.A09 Promote waitlisted attendee
- [x] M24.A10 Check in attendee

### M25 · Products

Manage items offered for purchase.

Evidence: `npm test -- m25` (server/test/catalog/commerce/m25.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M25.A01 Create product
- [x] M25.A02 Get product details
- [x] M25.A03 Search products
- [x] M25.A04 Update product details
- [x] M25.A05 Archive product
- [x] M25.A06 Add product variant
- [x] M25.A07 Update product variant
- [x] M25.A08 Set product SKU
- [x] M25.A09 Set inventory quantity
- [x] M25.A10 Get inventory availability

### M26 · Prices

Define product prices and billing intervals.

Evidence: `npm test -- m26` (server/test/catalog/commerce/m26.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M26.A01 Create product price
- [x] M26.A02 Get price details
- [x] M26.A03 List product prices
- [x] M26.A04 Update price label
- [x] M26.A05 Set price amount
- [x] M26.A06 Set price currency
- [x] M26.A07 Set billing interval
- [x] M26.A08 Set trial period
- [x] M26.A09 Set default product price
- [x] M26.A10 Archive price

### M27 · Quotes

Prepare proposed purchases for customer acceptance.

Evidence: `npm test -- m27` (server/test/catalog/commerce/m27.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M27.A01 Create quote
- [x] M27.A02 Get quote details
- [x] M27.A03 Search quotes
- [x] M27.A04 Add quote line item
- [x] M27.A05 Update quote line item
- [x] M27.A06 Set quote expiry
- [x] M27.A07 Apply quote discount
- [x] M27.A08 Send quote for acceptance
- [x] M27.A09 Record quote acceptance
- [x] M27.A10 Convert accepted quote to invoice

### M28 · Invoices

Issue invoices and track outstanding balances.

Evidence: `npm test -- m28` (server/test/catalog/commerce/m28.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M28.A01 Create invoice
- [x] M28.A02 Get invoice details
- [x] M28.A03 Search invoices
- [x] M28.A04 Add invoice line item
- [x] M28.A05 Update draft invoice
- [x] M28.A06 Set invoice due date
- [x] M28.A07 Issue invoice
- [x] M28.A08 Send invoice reminder
- [x] M28.A09 Void unpaid invoice
- [x] M28.A10 List overdue invoices

### M29 · Payments

Track payment attempts and invoice settlement.

Evidence: `npm test -- m29` (server/test/catalog/commerce/m29.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M29.A01 Create payment request
- [x] M29.A02 Get payment request
- [x] M29.A03 Cancel unpaid payment request
- [x] M29.A04 Record simulated payment
- [x] M29.A05 Get payment details
- [x] M29.A06 Search payments
- [x] M29.A07 Allocate payment to invoice
- [x] M29.A08 Remove payment allocation
- [x] M29.A09 Generate payment receipt
- [x] M29.A10 Get payment failure details

### M30 · Subscriptions

Manage recurring customer billing agreements.

Evidence: `npm test -- m30` (server/test/catalog/commerce/m30.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M30.A01 Create subscription
- [x] M30.A02 Get subscription details
- [x] M30.A03 Search subscriptions
- [x] M30.A04 Change subscription plan
- [x] M30.A05 Update subscription quantity
- [x] M30.A06 Set subscription trial end
- [x] M30.A07 Pause subscription
- [x] M30.A08 Resume subscription
- [x] M30.A09 Cancel subscription
- [x] M30.A10 Preview next subscription invoice

### M31 · Coupons

Configure and validate promotional discounts.

Evidence: `npm test -- m31` (server/test/catalog/commerce/m31.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M31.A01 Create coupon
- [x] M31.A02 Get coupon details
- [x] M31.A03 Search coupons
- [x] M31.A04 Update coupon description
- [x] M31.A05 Set discount value
- [x] M31.A06 Set coupon validity window
- [x] M31.A07 Set redemption limit
- [x] M31.A08 Restrict coupon to products
- [x] M31.A09 Validate coupon for order
- [x] M31.A10 Deactivate coupon

### M32 · Orders

Track purchases and fulfillment status.

Evidence: `npm test -- m32` (server/test/catalog/commerce/m32.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M32.A01 Create draft order
- [x] M32.A02 Get order details
- [x] M32.A03 Search orders
- [x] M32.A04 Add order line item
- [x] M32.A05 Update order quantity
- [x] M32.A06 Set order shipping address
- [x] M32.A07 Apply coupon to order
- [x] M32.A08 Submit order
- [x] M32.A09 Cancel order
- [x] M32.A10 Mark order fulfilled

### M33 · Refunds

Manage refund requests against recorded payments.

Evidence: `npm test -- m33` (server/test/catalog/commerce/m33.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M33.A01 Create refund request
- [x] M33.A02 Get refund request
- [x] M33.A03 Search refund requests
- [x] M33.A04 Set refund reason
- [x] M33.A05 Set partial refund amount
- [x] M33.A06 Check refundable balance
- [x] M33.A07 Approve refund request
- [x] M33.A08 Reject refund request
- [x] M33.A09 Execute simulated refund
- [x] M33.A10 Get refund execution status

### M34 · Tax Rules

Configure tax calculations for simulated sales.

Evidence: `npm test -- m34` (server/test/catalog/commerce/m34.spec.ts: one smoke and one invalid-input test per action), `npm run catalog:check`.

- [x] M34.A01 Create tax rule
- [x] M34.A02 Get tax rule
- [x] M34.A03 List tax rules
- [x] M34.A04 Set tax rate
- [x] M34.A05 Set applicable region
- [x] M34.A06 Set product tax category
- [x] M34.A07 Set tax-inclusive pricing
- [x] M34.A08 Record customer tax exemption
- [x] M34.A09 Calculate tax for order
- [x] M34.A10 Deactivate tax rule

### M35 · Websites

Manage sites and their page collections.

- [x] M35.A01 Create website
- [x] M35.A02 Get website settings
- [x] M35.A03 List websites
- [x] M35.A04 Rename website
- [x] M35.A05 Add website page
- [x] M35.A06 Set website home page
- [x] M35.A07 Update site navigation
- [x] M35.A08 Set site SEO defaults
- [x] M35.A09 Publish website
- [x] M35.A10 Unpublish website

Evidence: `npm run build && npx vitest run server/test/catalog/m35.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M35 10/10), server/test/catalog/batchF-contract.spec.ts (effects), server/test/migration016.spec.ts (seed determinism).

### M36 · Funnels

Configure ordered journeys toward conversion.

- [x] M36.A01 Create funnel
- [x] M36.A02 Get funnel definition
- [x] M36.A03 List funnels
- [x] M36.A04 Add funnel step
- [x] M36.A05 Reorder funnel steps
- [x] M36.A06 Remove funnel step
- [x] M36.A07 Link landing page to step
- [x] M36.A08 Set funnel conversion goal
- [x] M36.A09 Publish funnel
- [x] M36.A10 Get funnel conversion metrics

Evidence: `npm run build && npx vitest run server/test/catalog/m36.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M36 10/10), server/test/catalog/batchF-contract.spec.ts (effects), server/test/migration016.spec.ts (seed determinism).

### M37 · Landing Pages

Build and publish individual conversion pages.

- [x] M37.A01 Create landing page
- [x] M37.A02 Get landing page
- [x] M37.A03 Search landing pages
- [x] M37.A04 Update page content
- [x] M37.A05 Add page section
- [x] M37.A06 Reorder page sections
- [x] M37.A07 Attach form to page
- [x] M37.A08 Set page SEO metadata
- [x] M37.A09 Publish landing page
- [x] M37.A10 Unpublish landing page

Evidence: `npm run build && npx vitest run server/test/catalog/m37.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M37 10/10), server/test/catalog/batchF-contract.spec.ts (effects), server/test/migration016.spec.ts (seed determinism).

### M38 · Blogs

Manage articles and editorial publishing.

- [x] M38.A01 Create blog post
- [x] M38.A02 Get blog post
- [x] M38.A03 Search blog posts
- [x] M38.A04 Update blog post
- [x] M38.A05 Assign post author
- [x] M38.A06 Set post categories
- [x] M38.A07 Set post SEO metadata
- [x] M38.A08 Schedule post publication
- [x] M38.A09 Publish post
- [x] M38.A10 Unpublish post

Evidence: `npm run build && npx vitest run server/test/catalog/m38.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M38 10/10), server/test/catalog/batchF-contract.spec.ts (effects), server/test/migration016.spec.ts (seed determinism).

### M39 · Media Assets

Store and organize images and downloadable files.

- [x] M39.A01 Upload media asset
- [x] M39.A02 Get asset metadata
- [x] M39.A03 Search media assets
- [x] M39.A04 Rename media asset
- [x] M39.A05 Set asset alt text
- [x] M39.A06 Move asset to folder
- [x] M39.A07 Replace asset file
- [x] M39.A08 List asset references
- [x] M39.A09 Generate asset access link
- [x] M39.A10 Delete unreferenced asset

Evidence: `npm run build && npx vitest run server/test/catalog/m39.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M39 10/10), server/test/catalog/batchF-contract.spec.ts (effects), server/test/migration016.spec.ts (seed determinism).

### M40 · Courses

Configure learning programs and their structure.

Evidence: `npm test -- -t "M40"` (server/test/catalog/m40.spec.ts), `npm run catalog:check`.

- [x] M40.A01 Create course
- [x] M40.A02 Get course details
- [x] M40.A03 Search courses
- [x] M40.A04 Update course details
- [x] M40.A05 Add course section
- [x] M40.A06 Reorder course sections
- [x] M40.A07 Assign course instructor
- [x] M40.A08 Set course prerequisites
- [x] M40.A09 Publish course
- [x] M40.A10 Archive course

### M41 · Lessons

Manage lesson content and completion conditions.

Evidence: `npm test -- -t "M41"` (server/test/catalog/m41.spec.ts), `npm run catalog:check`.

- [x] M41.A01 Create lesson
- [x] M41.A02 Get lesson details
- [x] M41.A03 Search lessons
- [x] M41.A04 Update lesson content
- [x] M41.A05 Attach lesson media
- [x] M41.A06 Move lesson to course section
- [x] M41.A07 Set lesson release schedule
- [x] M41.A08 Set lesson completion criteria
- [x] M41.A09 Publish lesson
- [x] M41.A10 Unpublish lesson

### M42 · Enrollments

Manage learner access and learning progress.

Evidence: `npm test -- -t "M42"` (server/test/catalog/m42.spec.ts), `npm run catalog:check`.

- [x] M42.A01 Enroll learner in course
- [x] M42.A02 Get enrollment details
- [x] M42.A03 Search enrollments
- [x] M42.A04 Set enrollment expiry
- [x] M42.A05 Suspend enrollment
- [x] M42.A06 Resume enrollment
- [x] M42.A07 Revoke enrollment
- [x] M42.A08 Record lesson completion
- [x] M42.A09 Get learner progress
- [x] M42.A10 Issue course completion certificate

### M43 · Communities

Operate discussion spaces and moderate content.

Evidence: `npm test -- -t "M43"` (server/test/catalog/m43.spec.ts), `npm run catalog:check`.

- [x] M43.A01 Create community
- [x] M43.A02 Get community details
- [x] M43.A03 Update community guidelines
- [x] M43.A04 Create discussion channel
- [x] M43.A05 Join community
- [x] M43.A06 Leave community
- [x] M43.A07 Create community post
- [x] M43.A08 Reply to community post
- [x] M43.A09 Pin community post
- [x] M43.A10 Remove reported post

### M44 · Memberships

Manage access packages spanning courses and communities.

Evidence: `npm test -- -t "M44"` (server/test/catalog/m44.spec.ts), `npm run catalog:check`.

- [x] M44.A01 Create membership plan
- [x] M44.A02 Get membership plan
- [x] M44.A03 List membership plans
- [x] M44.A04 Update plan description
- [x] M44.A05 Add plan entitlement
- [x] M44.A06 Remove plan entitlement
- [x] M44.A07 Grant membership to contact
- [x] M44.A08 Set membership expiry
- [x] M44.A09 Revoke membership
- [x] M44.A10 Check member access

### M45 · Reviews

Collect and respond to customer reviews.

Evidence: `npm test -- -t "M45"` (server/test/catalog/m45.spec.ts), `npm run catalog:check`.

- [x] M45.A01 Create review request
- [x] M45.A02 Send review request
- [x] M45.A03 Cancel unsent review request
- [x] M45.A04 List review requests
- [x] M45.A05 Record simulated customer review
- [x] M45.A06 Search reviews
- [x] M45.A07 Get review details
- [x] M45.A08 Draft review response
- [x] M45.A09 Publish review response
- [x] M45.A10 Get review rating summary

### M46 · Business Listings

Manage business profiles in simulated directories.

Evidence: `npm test -- -t "M46"` (server/test/catalog/m46.spec.ts), `npm run catalog:check`.

- [x] M46.A01 Create business listing
- [x] M46.A02 Get listing details
- [x] M46.A03 Search business listings
- [x] M46.A04 Update listing name
- [x] M46.A05 Update listing address
- [x] M46.A06 Update listing phone
- [x] M46.A07 Set listing business hours
- [x] M46.A08 Set listing categories
- [x] M46.A09 Publish listing to simulated directory
- [x] M46.A10 Get listing sync status

### M47 · Support Tickets

Track customer issues and resolution work.

- [x] M47.A01 Create support ticket
- [x] M47.A02 Get ticket details
- [x] M47.A03 Search tickets
- [x] M47.A04 Assign ticket owner
- [x] M47.A05 Set ticket priority
- [x] M47.A06 Update ticket status
- [x] M47.A07 Add internal ticket note
- [x] M47.A08 Reply to ticket requester
- [x] M47.A09 Link ticket to contact
- [x] M47.A10 Get ticket SLA status

Evidence: `npm run build && npx vitest run server/test/catalog/M47.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M47 10/10), server/test/catalog/registry-batchH.spec.ts (effects), server/test/seed-batchH.spec.ts (seed determinism).

### M48 · Users

Manage platform user accounts and access.

- [x] M48.A01 Invite user
- [x] M48.A02 Get user profile
- [x] M48.A03 List users
- [x] M48.A04 Update user profile
- [x] M48.A05 Assign user role
- [x] M48.A06 Revoke user role
- [x] M48.A07 Deactivate user
- [x] M48.A08 Reactivate user
- [x] M48.A09 List user permissions
- [x] M48.A10 View user audit activity

Evidence: `npm run build && npx vitest run server/test/catalog/M48.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M48 10/10), server/test/catalog/registry-batchH.spec.ts (effects), server/test/seed-batchH.spec.ts (seed determinism).

### M49 · Teams

Organize users and shared work allocation.

- [x] M49.A01 Create team
- [x] M49.A02 Get team details
- [x] M49.A03 List teams
- [x] M49.A04 Rename team
- [x] M49.A05 Add team member
- [x] M49.A06 Remove team member
- [x] M49.A07 Assign team manager
- [x] M49.A08 Set team assignment strategy
- [x] M49.A09 Get team workload
- [x] M49.A10 Archive team

Evidence: `npm run build && npx vitest run server/test/catalog/M49.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M49 10/10), server/test/catalog/registry-batchH.spec.ts (effects), server/test/seed-batchH.spec.ts (seed determinism).

### M50 · Reports

Query business metrics and manage saved reports.

- [x] M50.A01 Create saved report
- [x] M50.A02 Get report definition
- [x] M50.A03 List saved reports
- [x] M50.A04 Update report filters
- [x] M50.A05 Set report date range
- [x] M50.A06 Set report grouping
- [x] M50.A07 Run report
- [x] M50.A08 Compare report periods
- [x] M50.A09 Export report results
- [x] M50.A10 Schedule report delivery

Evidence: `npm run build && npx vitest run server/test/catalog/M50.spec.ts` (smoke and invalid-input tests per action), `npm run catalog:check` (M50 10/10), server/test/catalog/registry-batchH.spec.ts (effects), server/test/seed-batchH.spec.ts (seed determinism).
