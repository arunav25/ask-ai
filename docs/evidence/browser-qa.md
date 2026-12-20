# Browser QA: journeys J1 to J7

Command: `npm run build && npm run test:e2e` (mock provider, temporary seeded data dir, Chromium). Run on 2026-12-20. Result: 66 passed and 1 skipped (a drawer test that only applies to the mobile width) in 4 consecutive runs, desktop (1280x800) and mobile (375x667). Against a server started by hand with the same environment (`BASE_URL=http://127.0.0.1:3100`): 64 passed, 1 skipped. Against a plain `npm start` server: only the `@portable` tests run (10 passed, the rest skip with a `@local` note, because that server has no scripted planner and no `/__e2e` routes).

Every mutation is confirmed by a state read through `GET /__e2e/state/:entity` or `GET /__e2e/hash` (see docs/UI.md). The mock planner is scripted by `server/test/agent/fixtures/e2e-*.json`. The planner's choices are therefore fixed. The tests prove the chat, the executor, the confirmation flow and the stored data, not planner quality.

| Journey | Spec | What the state read proves |
| --- | --- | --- |
| J1 create contact | `e2e/j1.spec.ts` (3 tests) | One contact per email, owner set, duplicate retry adds no second row |
| J2 vague goal | `e2e/j2.spec.ts` | Question and proposal change no table (hash equal). Only the approved, non-Facebook leads get a task |
| J3 new leads, no booking | `e2e/j3.spec.ts` (2) | Preview writes nothing. Approve creates exactly the 6 previewed tasks, none for the 2 booked leads. Decline leaves every table as it was |
| J4 assign and create tasks | `e2e/j4-j5.spec.ts` | One task per eligible lead, task owner equals lead owner, no work for inactive or unavailable reps, replied, booked and out-of-window leads untouched |
| J5 follow-up | `e2e/j4-j5.spec.ts` | Revised card keeps the earlier exclusion, old card is refused (409) and changes nothing, decline leaves state equal |
| J6 reminder drafts | `e2e/j6.spec.ts` | Drafts for the two eligible invoices, none for the 15-day, 14-day and recently reminded ones, no email has status `sent` |
| J7 ambiguity and unsupported | `e2e/j7.spec.ts` (2) | No write before the choice, only the chosen contact changes. Unsupported request changes nothing |
| J7 tool failure, partial success | `e2e/recovery.spec.ts`, `e2e/retry.spec.ts` (existing) | Exact counts, retry of failed steps only |

Core UI checks:

| Behaviour | Spec |
| --- | --- |
| Refresh persistence | `history.spec.ts`, `confirmation.spec.ts` (pending card after reload), `persistence.spec.ts` (clarification choices after reload), `j1.spec.ts` |
| Empty states | `empty-states.spec.ts` (no conversations, no messages, zero results versus a failed step) |
| Loading indicators | `loading.spec.ts` (response held by the test, indicator visible, send blocked, then gone) |
| Responsive (375 px) | `layout.spec.ts`, `a11y.spec.ts`, `persistence.spec.ts`, `empty-states.spec.ts`, `loading.spec.ts` |
| Keyboard only send and confirm | `keyboard.spec.ts`, `stream-approve.spec.ts`, `confirmation.spec.ts` |
| Console and failed request guard | automatic fixture in `e2e/fixtures.ts`, proved by `network-guard.spec.ts` |

Failure artifacts: a failing test leaves `test-results/<test>/test-failed-1.png` and `test-results/<test>/trace.zip`, and `playwright-report/`. This was seen on real failures while building the suite (for example `test-results/j4-j5-J4-eligible-leads-ge-5da58--and-nobody-else-is-touched-desktop/{test-failed-1.png,trace.zip}`). CI uploads both folders.

Known limits:
- J5 after-run variant (move the tasks of a finished run to tomorrow) is not in the browser suite. Task ids are generated, so a fixed planner fixture cannot name them. It stays covered at server level (`server/test/agent/followups.spec.ts`).
- J6 exclusions are shown by the plan the mock planner returns plus the stored drafts. The date and history rules are covered by `server/test/catalog/comms/j6-comms.spec.ts`.
- Mutating journeys change seed records, so they run once per data dir on the desktop project.
