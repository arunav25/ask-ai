# Benchmarks: baseline versus improved (T21)

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK.** Every number in the committed report comes from the scripted mock planner. Timings are mock compute only and carry no model time. Tokens are character-based estimates. Cost is an estimate from those tokens, not billing data. Live results are `unmeasured`: a live run needs a budget that the user states.

## Run it

```
npm ci && npm run build
npm run bench -- --provider mock                                          # writes bench-out/report.{json,md} and traces/
npm run bench -- --provider mock --out docs/evidence/bench --publish      # refresh the committed evidence and docs/benchmarks/latest.json
```

Flags: `--split dev|heldout|all`, `--ids a,b`, `--reps N` (default 1, max 20), `--timeout-ms N` (default 20000), `--out dir` (inside `bench-out/` or `docs/evidence/bench/`), `--publish`, `--cache cold` (warm runs are not implemented).

Exit codes: 0 report written (missed targets do not change it), 1 harness error, 2 bad usage or live gate, 4 targets file missing or stale.

The page `/#/benchmarks` shows `docs/benchmarks/latest.json` through `GET /api/benchmarks/latest`. The file must exist next to the server (`docs/benchmarks/`). Without it the page shows its empty state.

## Targets come first

`docs/benchmarks/targets.json` (and the table in `TARGETS.md`) holds the ten proposed targets from ENGINEERING.md "Predeclare targets", the dataset version and revision, the pricing and a change history. It was committed alone, before any benchmark code or result. `server/test/bench/targets.spec.ts` reads git history and checks that the commit that added it is older than the first commit that touches `docs/evidence/bench/` or `docs/benchmarks/latest.json` (skipped in a shallow clone).

The runner refuses to run (exit 4) when the file is missing, invalid, or records another dataset version or revision without a history row that explains it. To change a target, edit `targets.json` and `TARGETS.md`, add a `history` row (date, target, from, to, reason, dataset revision), and keep the old value in that row.

## Design

- Both paths replay the same 168 scenarios of the T20 dataset in the same order, with the same seeds, clocks, confirmations and fault injections. Each run boots a fresh app and data dir (cold). State is kept across the turns of one scenario.
- Baseline: `ASK_AI_IMPROVED=false` (all six flags off: lexical ranker, full schemas, no widening, serial reads, no caches). Improved: `ASK_AI_IMPROVED=true` (all six on, default tuning). The traces record the flags.
- Groups come from the scenario `complexity` field: `direct` or `complex`. Any other value fails.
- One sample is one scenario and repetition. First useful response of a scenario is that of its first turn. Completion is the sum of the turn latencies. Confirmation waiting is scripted and excluded from completion (kept in `workflowMs`).
- First useful response (from the agent trace, spinners and acknowledgements never count): clarification, answer, unsupported reply or confirmation request = retrieval + planning. A plan with finished steps = retrieval + planning + the shortest finished step. A retrieval miss, an invalid plan or a plan where nothing finished has no first useful response and is counted as "missing first".
- Percentiles use nearest rank: the value at rank `ceil(p/100 * n)` of the sorted samples. A p95 with n below 20 is flagged "low n".
- A timeout is a sample: counted in n, in the timeout count, as a failed task, and kept in the distribution at the timeout value. A missing first response is counted beside every percentile, never dropped from n.
- Cost per request is total spend divided by chat messages. Cost per successful task is total spend, failures and retries included, divided by successful scenarios. With zero successes it is `undefined`. Cost reduction is `(baseline - improved) / baseline` of cost per successful task, `undefined` when the baseline is zero.
- Quality uses the T20 scoring: selection, parameters (missing invocations fail), final state and task success, each with its denominator. Changes are percentage points for quality and relative change for counts and cost.
- Smoke coverage is read from `docs/evidence/smoke-actions/report.json`, not recomputed.
- The report is built from the trace files on disk (`traces/<path>/<scenario>.json`, extra repetitions as `.repN.json`). Counts, quality, tokens and cost are identical across repetitions and runs. Timings depend on the machine and are not compared.

## Reading the report

`report.json` and `report.md` hold run metadata (git SHA, dataset, targets blob hash and first commit, Node, OS, CPU, region, concurrency, repetitions, cache policy, timeout, pricing source and date, command), the latency, spend and quality tables, targets with met, missed, unmeasured or undefined, missed targets, regressions (improved versus baseline), failures with their reasons, a live section and the limitations.

Latency targets are checked against mock compute seconds. They are met trivially and say nothing about live latency. Do not quote them as performance.

## Trade-offs and limitations

- The improved path cuts prompt tokens and mock-derived cost, but it can fail scenarios that the baseline passes. The report lists them as regressions and failures with their ids. This task reports them and does not change the agent to hide them.
- Mock quality compares the shortlist, the validator and the executor on a scripted plan. It cannot show model quality.
- Latency has no model time. Improved can look slower in mock compute because it does more local work (context retrieval, caches). A smaller prompt would help real latency, which is not measured here.
- Cold runs only. Warm runs (shared caches) are not implemented.
- 168 scenarios. The 200 to 250 aim is open.

## Live runs

A live run is out of scope without a budget. `npm run bench -- --provider live` exits 2 and prints `live values: unmeasured`. It needs both `--budget-usd <n>`, a budget the user states, and `ASK_AI_BENCH_LIVE_AUTHORIZED=yes`, which only the user sets. Even then the live runner is not implemented in this task: it exits 2 before any key is read or any call is made. Tests use the mock provider only.
