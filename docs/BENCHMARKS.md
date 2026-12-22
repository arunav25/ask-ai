# Benchmarks: baseline versus improved (T21)

**The committed main report is a MOCK-LLM CHECK, NOT A LIVE BENCHMARK.** One separate live run is summarized under [Live results](#live-results-gemini-38-flash). Every number in the main report comes from the scripted mock planner. Timings are mock compute only and carry no model time. Tokens are character-based estimates. Cost is an estimate from those tokens, not billing data. A live run needs a budget that the user states (see Live runs).

## Run it

```
npm ci && npm run build
npm run bench -- --provider mock                                          # writes bench-out/report.{json,md} and traces/
npm run bench -- --provider mock --out docs/evidence/bench --publish      # refresh the committed evidence and docs/benchmarks/latest.json
```

Flags: `--split dev|heldout|all`, `--ids a,b`, `--reps N` (default 1, max 20), `--timeout-ms N` (default 20000), `--out dir` (inside `bench-out/` or `docs/evidence/bench/`), `--publish`, `--cache cold` (warm runs are not implemented).

Exit codes: 0 report written (missed targets and partial live runs do not change it), 1 harness error, 2 bad usage or live gate, 4 targets file missing or stale.

The page `/#/benchmarks` shows `docs/benchmarks/latest.json` through `GET /api/benchmarks/latest`. The file must exist next to the server (`docs/benchmarks/`). Without it the page shows its empty state.

## Targets come first

`docs/benchmarks/targets.json` (and the table in `TARGETS.md`) holds the ten proposed targets from ENGINEERING.md "Predeclare targets", the dataset version and revision, the pricing and a change history. It was committed alone, before any benchmark code or result. `server/test/bench/targets.spec.ts` reads git history and checks that the commit that added it is older than the first commit that touches `docs/evidence/bench/` or `docs/benchmarks/latest.json` (skipped in a shallow clone).

The runner refuses to run (exit 4) when the file is missing, invalid, or records another dataset version or revision without a history row that explains it. To change a target, edit `targets.json` and `TARGETS.md`, add a `history` row (date, target, from, to, reason, dataset revision), and keep the old value in that row.

## Design

- Both paths replay the same 169 scenarios of the T20 dataset (168, plus the J6 scenario from T32) in the same order, with the same seeds, clocks, confirmations and fault injections. Each run boots a fresh app and data dir (cold). State is kept across the turns of one scenario.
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
- 169 scenarios. The 200 to 250 aim is open.

## Live runs

A live run uses a real provider (`gemini`, `openai` or `anthropic`) and measures real latency (model time included), tokens, cost and quality. It never runs in CI or in tests. Tests use an injected fake provider.

```sh
ASK_AI_BENCH_LIVE_AUTHORIZED=yes npm run bench -- --provider gemini --budget-usd 2 --subset smoke --label smoke-1
ASK_AI_BENCH_LIVE_AUTHORIZED=yes npm run eval  -- --provider gemini --budget-usd 2 --subset smoke --label smoke-1
```

The gate stays as before and runs first. A live run needs all three: `--provider gemini|openai|anthropic`, `--budget-usd <n>` (a positive number the user states) and `ASK_AI_BENCH_LIVE_AUTHORIZED=yes` (set only by the user). Otherwise the command exits 2 and prints `Live values: unmeasured`. The old provider name `live` is refused. The provider key, model and prices come from the environment (`GEMINI_API_KEY`, `GEMINI_MODEL`, `ASK_AI_PRICE_*`, `ASK_AI_PRICE_SOURCE`, `ASK_AI_PRICE_AS_OF`; see docs/LLM.md). A Gemini or OpenAI run with unset prices exits 2, because cost and budget would mean nothing.

| Flag | Meaning |
| --- | --- |
| `--label <name>` | Output folder name. 1 to 64 characters of `a-z0-9._-`, no `..`, no separator. Default: provider and start time. An existing non-empty folder is refused. |
| `--resume <label>` | Continue that folder. Finished scenarios are skipped. Infra-failed and interrupted scenarios run again. Earlier spend counts against the budget. Refused if provider, model, prices, dataset, selection, repetitions or timeout differ. |
| `--concurrency <n>` | Scenarios in parallel, 1 to 32. Default 1. |
| `--max-rpm <n>` | Client-side cap on provider requests per minute, shared by all workers. Retries and repairs count. Default: unlimited. |
| `--subset smoke` | A fixed list of 10 scenarios that covers all 7 case types (`server/src/bench/live/smoke.ts`). A cheap first run. |
| `--split`, `--ids`, `--reps`, `--timeout-ms`, `--cache cold` | As in the mock run. The live timeout default is 180000 ms. Eval also takes `--case-type`. |

`--out` and `--publish` are refused in a live run.

Output goes to `docs/evidence/bench-live/<label>/` (bench) and `docs/evidence/eval-live/<label>/` (eval). It is never mixed with the mock evidence, and `docs/benchmarks/latest.json` is never written. The folder holds `run.json` (the manifest), `spend.jsonl` (one line per finished attempt of a scenario), `traces/`, and `report.json` and `report.md` (eval: `summary.json` and `summary.md`). The report header says `LIVE BENCHMARK` (eval: `LIVE EVAL`) and gives provider, model, pricing source and date, concurrency, `--max-rpm`, cache state, region (unknown: the endpoint is provider managed), git SHA, command, and the start and end time.

Before the first call the command prints an estimate of model calls for the chosen scenarios and paths. The estimate comes from a mock run of the same selection (offline, no provider call) and is a lower bound: retries and repairs add calls. Compare it with your provider's requests-per-day quota.

### Same conditions for both paths

Baseline and improved run on the same scenarios, provider, model and settings. Jobs are ordered scenario by scenario, so provider drift hits both paths alike. Every scenario boots a fresh app (cold). The seed is best effort: the dataset fixes clocks and ids, but a provider may ignore a sampling seed. Latency is wall-clock time of the chat request, so model time and network time are included. Time spent waiting for `--max-rpm` or a rate-limit pause is removed from the timings and reported as queue wait.

### Cost, budget and free tiers

Cost is computed from ledger tokens and the `ASK_AI_PRICE_*` rates, and the report labels it "priced at list rates". A free-tier project is billed $0 by the provider, but the computed cost still shows what a task costs on the paid tier. Live pricing comes from the provider config, not from the Claude pricing block in `targets.json`. The report says so. `--budget-usd` applies to the computed cost.

Before each scenario the runner checks the spend so far plus an estimate (the largest cost seen so far) against the budget. If the next scenario could exceed it, the run stops. In-flight scenarios finish, and the report states any overshoot. The partial report is marked `PARTIAL: budget reached`, and the command prints the `--resume <label>` command. Exit code 0.

### Rate limits and quotas

A 429 backs off and retries. The wait is the longest of the backoff, the `Retry-After` header and the Gemini `RetryInfo.retryDelay`, and all workers pause together. The runner tells a per-minute 429 from a daily quota: a Gemini `RESOURCE_EXHAUSTED` with a `QuotaFailure` whose quota id contains `PerDay` or `daily` (or an OpenAI `insufficient_quota` code) is a daily quota, and so is any retry delay over 5 minutes. A daily quota stops the run at once: no further provider call is made, the report is marked `PARTIAL: provider quota reached`, and the command prints the `--resume <label>` command for the next day. The runner never loops on a daily quota. Nothing assumes a free or a paid tier.

### Infra failures

A quota stop, a rate-limit give-up, a timeout while the model was working and a provider outage are infra failures, not task failures. They are counted separately by kind. They are left out of quality rates and latency, and a scenario with an infra failure on one path is left out on both paths. Their cost stays in total spend and in cost per successful task. A wrong model answer stays a task failure.

### Targets

`docs/benchmarks/targets.json` is not changed by a live run. The report compares live values with the same thresholds and shows met, missed or unmeasured. A live report cannot be published to `latest.json` by this command.


## Live results: Gemini 3.8 Flash

One live run, 22 Dec 2026: [report](evidence/bench-live/gemini-3.8-flash-68/report.md), with traces and the spend ledger in the same folder. The user approved a $10 budget; the run cost $1.25 at list prices ($0.75 input and $3.75 output per million tokens, thinking billed as output).

**Scenario subset (fixed rule, not hand-picked):** all 34 complex scenarios, plus every 4th direct scenario in id order (34). That is 68 of 169 scenarios, covering all 7 case types and 40 modules. Both paths ran the same 68 scenarios, cold, at concurrency 4. No infra failures (quota, rate limit, timeout).

| Measure | baseline | improved | Target |
| --- | ---: | ---: | --- |
| Direct first useful response p50 / p95 | 9.1 s / 16.9 s | 6.2 s / 21.8 s | p95 < 2 s, missed |
| Direct completion p50 / p95 | 8.4 s / 16.9 s | 6.3 s / 21.8 s | p95 < 4 s, missed |
| Complex first useful response p50 / p95 | 10.6 s / 38.1 s | 10.4 s / 29.6 s | p95 < 3 s, missed |
| Complex completion p50 / p95 | 18.0 s / 69.8 s | 15.6 s / 73.7 s | p95 < 12 s, missed |
| Input tokens | 214,231 | 145,754 (-32%) | |
| Output tokens (mostly thinking) | 143,453 | 118,657 | |
| Model calls (retries) | 91 (4) | 92 (5) | |
| Cost per successful task | $0.0129 | $0.0103 (-20.7%) | ≥ 30% less, missed |
| Action selection | 79.4% | 79.4% | ≥ 95%, missed |
| Parameter accuracy | 83.6% | 82.0% | ≥ 95%, missed |
| Final state | 92.6% | 94.1% | |
| Task success | 79.4% (54/68) | 79.4% (54/68) | ≥ 90%, missed |
| Unconfirmed sensitive mutations | 0 | 0 | 0, met |

**What the numbers say**

- Latency is dominated by model thinking time. Gemini 3.8 Flash bills thinking as output, and output tokens are almost as many as input tokens. The improved path is faster at p50 (6.2 s against 9.1 s for direct requests) but not at p95. The latency targets were set for the mock harness before any live run and were not met.
- The improved path cut input tokens by 32% and cost per successful task by 20.7%, at the same task success. Thinking tokens do not shrink with the prompt, so the cost gain is smaller than in the mock run (33.6%).
- The 14 failures on the improved path fall into two groups. The scoring was not changed after the run; these notes only explain the failures.
  - 7 picked the right action but failed an assertion that was written against the scripted plan: 5 "show me the first few" reads used the default page size 20 where the scenario expects 5 (E-direct-026, -034, -042, -046, -050); E-fail-014 created both tasks without the scenario's scripted idempotency keys, so the injected fault never fired; E-multi-014 filtered bookings inside the lead search instead of with a separate appointment search.
  - 7 are real agent failures: 2 asked a clarifying question instead of acting (E-direct-010, E-multi-003), 4 lead follow-up flows chose the wrong action, asked again or produced an invalid plan (E-follow-013 to -016), and 1 did not resolve "Ana" as an owner (E-multi-013).
- Not covered: the other 101 scenarios, other models, repeat runs (a live model can answer differently each time).

Reproduce (needs a Gemini key in the environment and your own budget):

```sh
ASK_AI_BENCH_LIVE_AUTHORIZED=yes GEMINI_MODEL=gemini-3.8-flash ASK_AI_PRICE_INPUT_PER_MTOK=0.75 ASK_AI_PRICE_OUTPUT_PER_MTOK=3.75 \
  ASK_AI_LLM_TIMEOUT_MS=60000 ASK_AI_LLM_TOTAL_TIMEOUT_MS=180000 \
  npm run bench -- --provider gemini --budget-usd 10 --ids <the --ids list in the report header> --label <new-label> --concurrency 4 --max-rpm 40
```

### Faster settings: same 68 scenarios, three model settings

Two more live runs on the same 68 scenarios and the same day: Gemini 3.8 Flash with `GEMINI_THINKING_LEVEL=low` ([report](evidence/bench-live/gemini-3.8-flash-low-68/report.md)), and Gemini 3.5 Flash-Lite, which does not think by default ([report](evidence/bench-live/gemini-3.5-flash-lite-68/report.md)). Flash-Lite is priced at $0.30 input and $2.50 output per million tokens. The two runs cost $0.46 together. No infra failures. A fourth run used Grok 4.20 non-reasoning (`grok-4.20-0309-non-reasoning`) through the `openai` provider with `OPENAI_BASE_URL=https://api.x.ai/v1` ([report](evidence/bench-live/grok-4.20-non-reasoning-68/report.md)), priced at $1.25 input, $0.20 cached input and $2.50 output per million tokens ([xAI pricing](https://docs.x.ai/developers/pricing)); it cost $0.38, with no infra failures. Values are for the improved path, with the baseline in brackets.

| Setting | Direct first useful p50 / p95 | Complex completion p50 / p95 | Task success | Selection | Cost per successful task |
| --- | --- | --- | --- | --- | --- |
| 3.8 Flash, default thinking | 6.2 s / 21.8 s (9.1 / 16.9) | 15.6 s / 73.7 s (18.0 / 69.8) | 79.4% (79.4%) | 79.4% | $0.0103 ($0.0129) |
| 3.8 Flash, low thinking | 3.8 s / 13.3 s (3.6 / 10.6) | 4.8 s / 10.4 s (5.2 / 18.8) | 64.7% (70.6%) | 70.6% | $0.0031 ($0.0039) |
| 3.5 Flash-Lite | 0.8 s / 1.3 s (1.0 / 1.8) | 1.5 s / 2.9 s (1.5 / 2.3) | 60.3% (63.2%) | 64.7% | $0.0015 ($0.0019) |
| Grok 4.20 non-reasoning (xAI) | 0.8 s / 1.3 s (0.8 / 1.7) | 1.6 s / 4.7 s (1.7 / 3.9) | 73.5% (**83.8%**) | 73.5% | $0.0030 ($0.0040) |

- **Latency:** thinking is most of the time. Low thinking cuts output tokens from about 119,000 to under 7,000 and complex p95 completion from 74 s to 10 s. Flash-Lite meets all four latency targets (p95 first useful response under 2 s and 3 s, completion under 4 s and 12 s), the only setting that does.
- **Cost:** low thinking costs 70% less per successful task than default thinking; Flash-Lite 85% less. The improved path saves 20.8% (low) and 19.5% (Flash-Lite) against its own baseline: short of the 30% target in every run.
- **Quality:** every step down in thinking loses task success: 79.4% to 64.7% to 60.3% on the improved path. On the two faster settings the improved path also scores below the baseline (by 5.9 and 2.9 points), so its smaller action shortlist costs some quality when the model reasons less. No setting meets the 90% task-success target, and none produced an unconfirmed sensitive change.
- **Grok:** the Grok baseline is the best single result: 83.8% task success, the highest of any run, while meeting all four latency targets (direct p95 under 1.7 s, complex completion p95 3.9 s). On Grok the improved path loses 10.3 points of task success against its own baseline (7 scenarios pass on baseline and fail on improved), so the action shortlist that saves 36% of input tokens is not worth its quality cost on this model. xAI also caches repeated prompt prefixes on its own (about 61,000 to 72,000 cached input tokens per path), which lowers cost on both paths.
- **Choice:** the code default stays the improved path, and the recorded demo uses 3.8 Flash with its default thinking, the setting its prompts were tested on. On these numbers the best measured configuration is Grok 4.20 non-reasoning on the baseline path (`ASK_AI_IMPROVED=false`); that is a configuration change, not a code change. `GEMINI_THINKING_LEVEL`, `GEMINI_MODEL`, `OPENAI_BASE_URL` and `ASK_AI_IMPROVED` let a deployment pick its trade-off. Sending simple single-action requests to a fast model and multi-step ones to a thinking model would combine both, but that routing is not built (see Growth beyond 500 actions in ARCHITECTURE.md).
