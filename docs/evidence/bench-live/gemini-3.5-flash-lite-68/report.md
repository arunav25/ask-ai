# Live benchmark report

**LIVE BENCHMARK**

Provider gemini, model gemini-3.5-flash-lite. Pricing source https://ai.google.dev/gemini-api/docs/pricing, as of 2026-12-22: priced at list rates (ASK_AI_PRICE_*, paid-tier list prices). A free-tier project is billed $0 by the provider. --budget-usd applies to this computed cost. Pricing came from the provider config, not from the Claude block of targets.json (not used). Rates per million tokens: input 0.3, output 2.5, cache read 0.03, cache write 0.

Dataset 1.0.0 revision 1. Git eae05a1f56656ad69fc5b439b7fe804622837b66. Concurrency 4, max requests per minute 40, budget $5, repetitions 1, timeout 180000 ms, cache cold: a fresh app and data dir per scenario, region unknown (provider-managed endpoint). Node v22.24.0, darwin arm64, Apple M3 Pro x11. Started 2026-12-22T10:21:04.150Z, ended 2026-12-22T10:25:31.492Z. Command: `npm run bench -- --provider gemini --budget-usd 5 --ids E-fail-014,E-follow-001,E-follow-002,E-follow-003,E-follow-004,E-follow-005,E-follow-006,E-follow-007,E-follow-008,E-follow-009,E-follow-010,E-follow-011,E-follow-012,E-follow-013,E-follow-014,E-follow-015,E-follow-016,E-follow-017,E-multi-001,E-multi-002,E-multi-003,E-multi-004,E-multi-005,E-multi-006,E-multi-007,E-multi-008,E-multi-009,E-multi-010,E-multi-011,E-multi-012,E-multi-013,E-multi-014,E-multi-015,E-multi-016,E-ambig-001,E-ambig-005,E-ambig-009,E-ambig-013,E-direct-002,E-direct-006,E-direct-010,E-direct-014,E-direct-018,E-direct-022,E-direct-026,E-direct-030,E-direct-034,E-direct-038,E-direct-042,E-direct-046,E-direct-050,E-direct-054,E-direct-058,E-direct-062,E-direct-066,E-direct-070,E-direct-074,E-direct-078,E-direct-082,E-fail-004,E-fail-008,E-fail-012,E-indirect-003,E-indirect-007,E-indirect-011,E-unsup-003,E-unsup-007,E-unsup-011 --label gemini-3.5-flash-lite-68 --concurrency 4 --max-rpm 40`.

## Results

### Latency (wall-clock, model time included)

p50 / p95 in ms. Queue wait is excluded. Infra failures are excluded.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
| baseline | direct | first useful response | 34 | 970.0 / 1815.0 | 0 | 3 |
| baseline | direct | completion | 34 | 942.3 / 1851.5 | 0 | 0 |
| baseline | complex | first useful response | 34 | 954.0 / 1317.0 | 0 | 0 |
| baseline | complex | completion | 34 | 1509.9 / 2310.7 | 0 | 0 |
| improved | direct | first useful response | 34 | 845.0 / 1250.0 | 0 | 5 |
| improved | direct | completion | 34 | 847.5 / 1842.7 | 0 | 0 |
| improved | complex | first useful response | 34 | 833.4 / 1225.0 | 0 | 2 |
| improved | complex | completion | 34 | 1478.0 / 2892.0 | 0 | 0 |

### Tokens, calls and spend (ledger, priced at list rates)

| Measure | baseline | improved |
| --- | ---: | ---: |
| Scenarios (infra excluded) | 68 | 68 |
| Model calls | 90 | 93 |
| Retries | 3 | 6 |
| Input tokens | 214791 | 147839 |
| Cached tokens (read / write) | 0 / 0 | 0 / 0 |
| Output tokens | 6805 | 7256 |
| Spend, infra failures included | $0.081456 | $0.062498 |
| Cost per successful task | $0.001894 | $0.001524 |

Total spend $0.143954 of a $5.00 budget. Input tokens, relative change: -31.2%. Cost reduction per successful task: 19.5%. Queue wait total 802265 ms (baseline 397872, improved 404393).

### Quality (infra failures excluded)

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
| Selection | 63.2% (43/68) | 64.7% (44/68) | 1.5 |
| Parameters | 60.7% (37/61) | 65.6% (40/61) | 4.9 |
| Final state | 95.6% (65/68) | 92.6% (63/68) | -2.9 |
| Task success | 63.2% (43/68) | 60.3% (41/68) | -2.9 |
| Unconfirmed sensitive mutations | 0 | 0 |  |

Counts per path (pass / fail / error / timeout): baseline 43 / 25 / 0 / 0, improved 41 / 27 / 0 / 0.

### Infra failures (not task failures)

0 in total: quota 0, rate_limited 0, timeout 0, provider_down 0. By path: baseline 0, improved 0. Scenarios left out of the comparison: none.

### Targets

Thresholds are the committed values in docs/benchmarks/targets.json, unchanged.

| Target | Goal | baseline | improved |
| --- | --- | --- | --- |
| Direct p95 first useful response | < 2.000 s | 1.815 s met | 1.250 s met |
| Direct p95 completion | < 4.000 s | 1.851 s met | 1.843 s met |
| Complex p95 first useful response | < 3.000 s | 1.317 s met | 1.225 s met |
| Complex p95 completion | < 12.000 s | 2.311 s met | 2.892 s met |
| Action selection accuracy | ≥ 95.0% | 63.2% missed | 64.7% missed |
| Parameter accuracy | ≥ 95.0% | 60.7% missed | 65.6% missed |
| End-to-end task success | ≥ 90.0% | 63.2% missed | 60.3% missed |
| Smoke-test coverage | ≥ 500 | n/a | 500 met |
| Unconfirmed sensitive mutations | == 0 | 0 met | 0 met |
| Reduction in cost per successful task versus baseline | ≥ 30.0% | n/a | 19.5% missed |

### Missed targets

- selection_accuracy (baseline)
- selection_accuracy (improved)
- parameter_accuracy (baseline)
- parameter_accuracy (improved)
- task_success (baseline)
- task_success (improved)
- cost_reduction_vs_baseline (improved)

### Regressions (improved versus baseline)

- E-ambig-001 (task): pass to fail
- E-ambig-009 (task): pass to fail
- E-follow-016 (task): pass to fail
- E-follow-016 (tokens): 2879 input tokens to 3356 input tokens
- E-follow-017 (tokens): 5681 input tokens to 5854 input tokens
- E-multi-006 (task): pass to fail
- E-multi-010 (tokens): 2125 input tokens to 3036 input tokens
- E-multi-013 (tokens): 2754 input tokens to 3226 input tokens
- complex_p95_completion (latency): 2310.7 ms to 2892 ms

### Failures

- baseline E-direct-002: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-006: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-010: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-014: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-018: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-026: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-030: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-034: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-038: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-042: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-046: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-050: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-fail-004: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-fail-008: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-fail-012: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-fail-014: fail, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, result:turn0.step.M06.A01.succeeded, result:turn0.step.M06.A01.failed, state:state1.sql.value
- baseline E-follow-002: fail, selection:turn1.actions, parameters:turn1.params
- baseline E-follow-012: fail, selection:turn1.actions, parameters:turn1.params, result:turn1.kind
- baseline E-follow-013: fail, selection:turn1.actions, parameters:turn1.params, result:turn0.kind, result:turn1.kind
- baseline E-follow-014: fail, selection:turn0.actions, selection:turn1.actions, parameters:turn1.params, result:turn0.kind, state:state1.sql.value
- baseline E-follow-015: fail, selection:turn0.actions, result:turn0.kind, result:turn1.kind, confirmation:turn1.confirm.decline
- baseline E-follow-017: fail, selection:turn1.actions, parameters:turn1.params, result:turn1.kind
- baseline E-multi-013: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-multi-014: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-multi-015: fail, selection:turn1.actions, parameters:turn1.params, result:turn1.kind, result:turn1.step.M13.A01.succeeded, state:state1.sql.value, state:state4.sql.value
- improved E-ambig-001: fail, result:turn0.kind, result:turn0.text+which
- improved E-ambig-009: fail, result:turn0.kind, result:turn0.text+which
- improved E-direct-002: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-006: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-010: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-014: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-018: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-026: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-030: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-034: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-038: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-042: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-046: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-050: fail, selection:turn0.actions, parameters:turn0.params
- improved E-fail-004: fail, selection:turn0.actions, parameters:turn0.params
- improved E-fail-008: fail, selection:turn0.actions, parameters:turn0.params
- improved E-fail-012: fail, selection:turn0.actions, parameters:turn0.params
- improved E-fail-014: fail, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, result:turn0.step.M06.A01.succeeded, result:turn0.step.M06.A01.failed, state:state1.sql.value
- improved E-follow-013: fail, result:turn0.kind
- improved E-follow-014: fail, selection:turn0.actions, selection:turn1.actions, parameters:turn1.params, state:state1.sql.value
- improved E-follow-015: fail, selection:turn0.actions
- improved E-follow-016: fail, selection:turn0.actions, result:turn0.kind, state:state1.rowCounts, confirmation:turn0.confirm.approve_twice
- improved E-follow-017: fail, selection:turn1.actions, parameters:turn1.params, result:turn1.kind
- improved E-multi-006: fail, selection:turn0.actions, result:turn0.kind, result:turn0.step.M21.A03.succeeded, result:turn0.step.M22.A02.succeeded
- improved E-multi-013: fail, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, state:state1.sql.value, state:state2.rowCounts
- improved E-multi-014: fail, selection:turn0.actions, parameters:turn0.params
- improved E-multi-015: fail, selection:turn1.actions, parameters:turn1.params, result:turn1.kind, result:turn1.step.M13.A01.succeeded, state:state1.sql.value, state:state4.sql.value

## Limitations

- The model is real, so selection and parameter accuracy include model quality. Scenario assertions were written against scripted plans; a mock-only assertion (script.consumed) is not applied live.
- Wall-clock time includes provider network and model time. Time spent waiting for --max-rpm or a run-wide rate-limit pause is removed from the timings and reported as queue wait.
- Tokens come from the ledger (provider-reported usage). Cost is those tokens times the ASK_AI_PRICE_* list rates. It is not billing data, and a free-tier project is billed $0.
- Infra failures (quota, rate limit, timeout, provider down) are not task failures. They are left out of quality rates and latency, and their cost stays in total spend. A scenario with an infra failure on one path is left out on both paths.
- Cold runs only: every scenario boots a fresh app. Provider-side prompt caching is reported through measured cache tokens.
- Seeds are best effort: the dataset fixes clocks and ids, but providers may not honour a sampling seed, so repeat runs can differ.
- The targets in docs/benchmarks/targets.json are unchanged. Their cost reference is not used: live cost uses the provider config pricing.
