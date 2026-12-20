# Acceptance audit R01–R14

Audited commit: `6e7df7b` (master). Node v22.24.0, npm 10.9.9, mock provider only. No live model call was made. Sanitized command output: [evidence/audit/commands.txt](evidence/audit/commands.txt).

Verdicts: Verified, Failed, Unmeasured, Outstanding, Optional. A requirement can carry more than one. The audit adds no feature and fixes nothing.

## Commands run

| Command | Result |
| --- | --- |
| `npm ci`, `npm run typecheck`, `npm run lint`, `npm run build` | pass |
| `npm run catalog:check`, `npm test` | pass: 160 files, 2210 tests passed, 1 skipped |
| `npm run test:smoke-actions` | pass: 500 handlers (501 tests); report unchanged in git |
| `npm run eval -- --provider mock` | exit 0: 169/169 pass, 0 unconfirmed sensitive mutations |
| `npm run bench -- --provider mock` | exit 0: baseline 169/169, improved 165/169, no missed targets |
| `npm run verify:clean` (clone of HEAD, scrubbed env: seed, start, `GET /health`, chat, reset, re-seed hash, eval, bench, test, clean tree) | RESULT PASS |

Full CI run by hand: unverified. The `CI` workflow's `workflow_dispatch` with `full` ticked could not be started from the audit environment (`gh workflow run ci.yml` returned HTTP 403, "Resource not accessible by integration"), so there is no run ID. The local `npm test` and `npm run test:smoke-actions` runs above cover the same suites. A person should run Actions > CI > Run workflow with full and record the run ID here.

`npm run test:e2e` (browser) was not run in this audit. Its evidence is the committed [browser QA](evidence/browser-qa.md) and the CI `e2e` job.

## Verdicts

| ID | Verdict | Evidence |
| --- | --- | --- |
| R01 | Verified | `verify:clean` steps `start-server`, `health`, `chat`; `server/test/agent/j1.spec.ts`; `e2e/j1.spec.ts` (committed record only) |
| R02 | Verified | `npm run catalog:check -- --strict`; `server/test/catalogCheck.spec.ts`; extension fixture `server/test/fixtures/extension/M99.ts` in `registry.spec.ts` |
| R03 | Verified | `server/test/seed.spec.ts`, `seed-domain.spec.ts`, `server/test/catalog/invalid-input.spec.ts`; `verify:clean` steps `seed`, `reset`, `reseed-hash` |
| R04 | Verified (mock only) | `server/test/agent/retrieval.spec.ts`, `server/test/eval/dataset.spec.ts`; eval selection 168/168, parameters 140/140. The planner is scripted, so this does not measure model quality. |
| R05 | Verified | `server/test/agent/followups.spec.ts`, `server/test/agent/recovery/` |
| R06 | Verified | `server/test/agent/fanout.spec.ts`, `server/test/domain/followup-domain.spec.ts`, `server/test/agent/j3.spec.ts` |
| R07 | Verified | `server/test/agent/confirmation.spec.ts`; eval reports 0 unconfirmed sensitive mutations |
| R08 | Verified | `server/test/agent/recovery/`, `server/test/agent/executor.spec.ts`; eval category `unsupported` 13/13 |
| R09 | Verified | `docs/evidence/eval/coverage.md` (169 scenarios, 50 modules, 7 categories), `docs/evidence/eval/summary.md`, `docs/evidence/smoke-actions/report.md` (500/500), traces in `docs/evidence/eval/traces/` |
| R10 | Verified (mock) and Unmeasured (live) | `docs/benchmarks/targets.json`, `docs/evidence/bench/report.md`, traces in `docs/evidence/bench/traces/`. Live latency and cost are unmeasured. |
| R11 | Verified | `npm run verify:clean` (this audit) and [clean-checkout.md](evidence/clean-checkout.md) |
| R12 | Verified | `npm run docs:check` (step `docs-check` in `verify:clean`); README R12 topic index |
| R13 | Outstanding | No recording is in the repository. A person must record it ([DEMO.md](DEMO.md) has the script). |
| R14 | Outstanding | Needs a video and a human check of access. `gh repo view` reports the repository as PRIVATE, so reviewer access is not shown. |

## Outstanding work

- Full CI run with `full` ticked: not started (see Commands run). Needs a person.
- R13: the 2–5 minute demo video. Not recorded.
- R14: submission package. The video is missing, and a person must confirm a reviewer can open the repository and the video.
- TODO Phase 5: the regression run item stays open.
- TODO Phase 3: the extension-registration item stays unticked in TODO.md, although `registry.spec.ts` covers it. A person should decide whether to tick it.

## Failed checks

None of the commands above failed. One result needs triage:

- The improved path fails 4 of 169 scenarios in the mock benchmark and the baseline passes them: E-multi-005, E-multi-006, E-multi-013 (multi-module plans, `error:turn0.http`) and E-multi-016 (the J6 chat scenario added in T32; the improved retrieval path does not shortlist the render and draft actions for its second turn). The benchmark report lists them as regressions. They do not miss a declared target (task success 98.2% against 90%). This is a quality regression to fix in a later task. The eval run on the same dataset passes 169/169, so the two runners disagree for these scenarios. This audit did not find the cause.

## Unmeasured values

- Live latency p50/p95 (first useful response and completion), all live token counts, calls, retries and cost per request and per successful task.
- Live selection, parameter and task success rates.
- Mock timings are compute only and say nothing about model time.

## Optional items

- Grow the dataset from 169 to 200–250 scenarios.
- Docker setup (documented as not provided).
- Browser E2E for J2 and J4 (tested at HTTP level only), and for clarification option buttons.
