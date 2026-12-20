# Evaluation framework (T20)

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK.** The planner model is scripted. The runner checks the real agent loop (retrieval shortlist, plan validator, executor, confirmation, recovery, handlers and state). It does not measure model quality, latency or cost.

## Run it

```
npm run build
npm run eval:coverage                                  # modules by case types, minimums, registry ids
npm run eval -- --provider mock                        # all scenarios, exit 0 only if all pass
npm run eval -- --provider mock --out eval-out/run1    # also write summary and one trace per scenario
npm run eval -- --seed-wrong [swap_action|change_arg|drop_write|extra_write|add_send|change_final_state|all]
```

Flags: `--split dev|heldout|all`, `--ids a,b`, `--case-type direct`, `--timeout-ms 20000`. `--out` must be inside `eval-out/` or `docs/evidence/eval/`. Any `--provider` other than `mock` exits 2. No fallback is used.

Exit codes: 0 all pass. 1 a scenario failed or errored, or coverage broke. 2 bad usage. 3 a seeded wrong result went unseen. `--seed-wrong` exits 1 when every wrong result was caught. That is the success case.

## What a run does

1. Each scenario gets a fresh temp data dir: migrate, seed, apply the scenario timezone, fixed clock and sequential ids. Nothing is shared between scenarios, so order does not matter.
2. Turns of one scenario share the conversation and the database. Confirmation events (`approve`, `decline`, `approve_twice`) run after the turn they name.
3. The scripted plan of each turn is the mock planner output. It always goes through the real plan validator, so an action outside the retrieval shortlist or an id the user never named is rejected exactly as in production. Selection therefore measures the scripted plan plus the validator and the shortlist.
4. A recording wrapper on the existing fault hook captures every dispatch with its real arguments. Argument predicates read those, not the masked trace.
5. Assertions: expected actions (ordered groups, free order inside a group, alternatives, count ranges, extra reads tolerated, extra writes fail), argument predicates, result status and text, state (`sql` single SELECT, `readback` through a read action, `rowCounts`), and forbidden effects (`noWrites`, `noWritesTo`, `noActions`, `noUnconfirmedSensitive`, which is always checked).
6. One trace per scenario: ids, candidates, selected actions, sanitized args (emails masked, phones and secrets dropped), confirmations, attempts, errors, mock-derived usage, state diff and every assertion result. No prompts and no model reasoning.

A throw or a timeout is an `error`, counted in the denominator, and fails the run. A measurement that was not taken is `{"status":"unmeasured"}` in JSON and `unmeasured` in text. A ratio with a zero denominator prints `undefined`. Latency and cost are always `unmeasured` here. Token counts are marked `mock-derived` (character based, not billing data).

## Dataset

`server/eval/scenarios/*.json`, dataset version in each file, revision bumped by hand. Scenario fields: id, title, modules, caseType, complexity, split, kinds, journey, pairedWith, seed, clock, timezone, turns (user text plus scripted plan), confirmations, faults, expectedActions, expectedResult, stateAssertions, forbiddenEffects. Unknown fields are rejected.

The 50 module ids come from the catalog in TODO.md. The seven case types come from the coverage line in PRD.md. Neither list is copied into the code.

`npm run eval:coverage` fails when a module or case type is missing, a module has fewer than 2 primary scenarios or 2 case types, a case type has fewer than 10 scenarios, there are fewer than 100 scenarios or 20 held-out ones, an id is duplicated, an action id is not in the registry, a scenario lacks an action or result expectation or a state or forbidden-effect assertion, or a near-miss has no forbidden effect.

The module scenarios and journeys are produced by `scripts/eval/generate.mts` (`npx tsx scripts/eval/generate.mts`) and the output is committed. Expected values come from the seeded data. To add a scenario by hand, add it to a JSON file, run `npm run eval -- --ids <id>`, then `npm run eval:coverage`.

Held-out scenarios (`split: heldout`) are paraphrases and near-misses of dev scenarios with the same expected actions. Do not use them to tune retrieval, prompts or fixtures.

J4 is covered here by the three-module read. The confirmed fan-out write is covered by `server/test/agent/fanout.spec.ts`.

## Evidence

`docs/evidence/eval/` holds the normalized mock run: `summary.{json,md}`, `coverage.{json,md}` and `traces/`. Normalization removes only timestamps, durations, tokens and state hashes, and renames random ids by order of appearance. Regenerate with `npm run build && npm run eval -- --provider mock --out docs/evidence/eval`. CI (full run) fails if the files are stale.

## Growing beyond 100 scenarios

Add files under `server/eval/scenarios/`. The loader reads every `*.json`, sorts by id and rejects duplicates. Raise the minimums in `server/src/eval/coverage.ts` when the dataset grows. Live runs (`npm run eval -- --provider gemini|openai|anthropic --budget-usd <n>`, gated by `ASK_AI_BENCH_LIVE_AUTHORIZED=yes`) write to `docs/evidence/eval-live/<label>/` and are described in docs/BENCHMARKS.md (Live runs). Baseline versus improved reports with latency and cost are in `npm run bench`. The summary shape (per-scenario ids, status, split, case type) is stable for them.
