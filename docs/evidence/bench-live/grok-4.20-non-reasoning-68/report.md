# Live benchmark report

**LIVE BENCHMARK**

Provider openai, model grok-4.20-0309-non-reasoning. Pricing source https://docs.x.ai/developers/pricing, as of 2026-12-22: priced at list rates (ASK_AI_PRICE_*, paid-tier list prices). A free-tier project is billed $0 by the provider. --budget-usd applies to this computed cost. Pricing came from the provider config, not from the Claude block of targets.json (not used). Rates per million tokens: input 1.25, output 2.5, cache read 0.2, cache write 0.

Dataset 1.0.0 revision 1. Git 46e623dae3883541eabd7a5660a6ce9886d18781. Concurrency 4, max requests per minute 40, budget $5, repetitions 1, timeout 180000 ms, cache cold: a fresh app and data dir per scenario, region unknown (provider-managed endpoint). Node v22.24.0, darwin arm64, Apple M3 Pro x11. Started 2026-12-22T11:06:43.571Z, ended 2026-12-22T11:11:13.612Z. Command: `npm run bench -- --provider openai --budget-usd 5 --ids E-fail-014,E-follow-001,E-follow-002,E-follow-003,E-follow-004,E-follow-005,E-follow-006,E-follow-007,E-follow-008,E-follow-009,E-follow-010,E-follow-011,E-follow-012,E-follow-013,E-follow-014,E-follow-015,E-follow-016,E-follow-017,E-multi-001,E-multi-002,E-multi-003,E-multi-004,E-multi-005,E-multi-006,E-multi-007,E-multi-008,E-multi-009,E-multi-010,E-multi-011,E-multi-012,E-multi-013,E-multi-014,E-multi-015,E-multi-016,E-ambig-001,E-ambig-005,E-ambig-009,E-ambig-013,E-direct-002,E-direct-006,E-direct-010,E-direct-014,E-direct-018,E-direct-022,E-direct-026,E-direct-030,E-direct-034,E-direct-038,E-direct-042,E-direct-046,E-direct-050,E-direct-054,E-direct-058,E-direct-062,E-direct-066,E-direct-070,E-direct-074,E-direct-078,E-direct-082,E-fail-004,E-fail-008,E-fail-012,E-indirect-003,E-indirect-007,E-indirect-011,E-unsup-003,E-unsup-007,E-unsup-011 --label grok-4.20-non-reasoning-68 --concurrency 4 --max-rpm 40`.

## Results

### Latency (wall-clock, model time included)

p50 / p95 in ms. Queue wait is excluded. Infra failures are excluded.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
| baseline | direct | first useful response | 34 | 842.0 / 1665.0 | 0 | 3 |
| baseline | direct | completion | 34 | 855.0 / 1667.8 | 0 | 0 |
| baseline | complex | first useful response | 34 | 968.0 / 1967.0 | 0 | 1 |
| baseline | complex | completion | 34 | 1710.5 / 3872.8 | 0 | 0 |
| improved | direct | first useful response | 34 | 763.0 / 1348.0 | 0 | 3 |
| improved | direct | completion | 34 | 767.4 / 1350.2 | 0 | 0 |
| improved | complex | first useful response | 34 | 911.8 / 1656.0 | 0 | 3 |
| improved | complex | completion | 34 | 1624.2 / 4747.9 | 0 | 0 |

### Tokens, calls and spend (ledger, priced at list rates)

| Measure | baseline | improved |
| --- | ---: | ---: |
| Scenarios (infra excluded) | 68 | 68 |
| Model calls | 94 | 94 |
| Retries | 7 | 7 |
| Input tokens | 160724 | 102320 |
| Cached tokens (read / write) | 71936 / 0 | 60800 / 0 |
| Output tokens | 4623 | 4769 |
| Spend, infra failures included | $0.226859 | $0.151995 |
| Cost per successful task | $0.003980 | $0.003040 |

Total spend $0.378854 of a $5.00 budget. Input tokens, relative change: -36.3%. Cost reduction per successful task: 23.6%. Queue wait total 786432 ms (baseline 343770, improved 442662).

### Quality (infra failures excluded)

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
| Selection | 83.8% (57/68) | 73.5% (50/68) | -10.3 |
| Parameters | 86.9% (53/61) | 75.4% (46/61) | -11.5 |
| Final state | 95.6% (65/68) | 94.1% (64/68) | -1.5 |
| Task success | 83.8% (57/68) | 73.5% (50/68) | -10.3 |
| Unconfirmed sensitive mutations | 0 | 0 |  |

Counts per path (pass / fail / error / timeout): baseline 57 / 11 / 0 / 0, improved 50 / 18 / 0 / 0.

### Infra failures (not task failures)

0 in total: quota 0, rate_limited 0, timeout 0, provider_down 0. By path: baseline 0, improved 0. Scenarios left out of the comparison: none.

### Targets

Thresholds are the committed values in docs/benchmarks/targets.json, unchanged.

| Target | Goal | baseline | improved |
| --- | --- | --- | --- |
| Direct p95 first useful response | < 2.000 s | 1.665 s met | 1.348 s met |
| Direct p95 completion | < 4.000 s | 1.668 s met | 1.350 s met |
| Complex p95 first useful response | < 3.000 s | 1.967 s met | 1.656 s met |
| Complex p95 completion | < 12.000 s | 3.873 s met | 4.748 s met |
| Action selection accuracy | ≥ 95.0% | 83.8% missed | 73.5% missed |
| Parameter accuracy | ≥ 95.0% | 86.9% missed | 75.4% missed |
| End-to-end task success | ≥ 90.0% | 83.8% missed | 73.5% missed |
| Smoke-test coverage | ≥ 500 | n/a | 500 met |
| Unconfirmed sensitive mutations | == 0 | 0 met | 0 met |
| Reduction in cost per successful task versus baseline | ≥ 30.0% | n/a | 23.6% missed |

### Missed targets

- selection_accuracy (baseline)
- selection_accuracy (improved)
- parameter_accuracy (baseline)
- parameter_accuracy (improved)
- task_success (baseline)
- task_success (improved)
- cost_reduction_vs_baseline (improved)

### Regressions (improved versus baseline)

- E-direct-002 (tokens): 110 input tokens to 1486 input tokens
- E-direct-010 (task): pass to fail
- E-direct-026 (task): pass to fail
- E-direct-030 (task): pass to fail
- E-direct-046 (task): pass to fail
- E-direct-070 (tokens): 73 input tokens to 951 input tokens
- E-follow-006 (task): pass to fail
- E-follow-011 (task): pass to fail
- E-follow-017 (task): pass to fail
- E-indirect-003 (tokens): 9 input tokens to 1069 input tokens
- E-multi-001 (tokens): 42 input tokens to 980 input tokens
- E-multi-011 (tokens): 1496 input tokens to 1505 input tokens
- complex_p95_completion (latency): 3872.8 ms to 4747.9 ms

### Failures

- baseline E-direct-034: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-direct-042: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-fail-014: fail, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, result:turn0.step.M06.A01.succeeded, result:turn0.step.M06.A01.failed, state:state1.sql.value
- baseline E-follow-002: fail, selection:turn1.actions, parameters:turn1.params
- baseline E-follow-013: fail, selection:turn1.actions, parameters:turn1.params, result:turn1.kind
- baseline E-follow-014: fail, selection:turn0.actions, selection:turn1.actions, parameters:turn1.params, result:turn1.kind, result:turn1.step.M06.A01.succeeded, state:state1.sql.value, state:state3.rowCounts, confirmation:turn1.confirm.approve
- baseline E-follow-015: fail, selection:turn0.actions, result:turn1.kind, confirmation:turn1.confirm.decline
- baseline E-follow-016: fail, selection:turn0.actions, result:turn0.kind, state:state1.rowCounts, confirmation:turn0.confirm.approve_twice
- baseline E-multi-007: fail, selection:turn0.actions, result:turn0.kind, result:turn0.step.M26.A03.succeeded
- baseline E-multi-013: fail, selection:turn0.actions, parameters:turn0.params
- baseline E-multi-014: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-010: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-026: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-030: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-034: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-042: fail, selection:turn0.actions, parameters:turn0.params
- improved E-direct-046: fail, selection:turn0.actions, parameters:turn0.params
- improved E-fail-014: fail, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, result:turn0.step.M06.A01.succeeded, result:turn0.step.M06.A01.failed, state:state1.sql.value
- improved E-follow-002: fail, selection:turn1.actions, parameters:turn1.params
- improved E-follow-006: fail, selection:turn1.actions, parameters:turn1.params
- improved E-follow-011: fail, selection:turn1.actions, parameters:turn1.params
- improved E-follow-013: fail, selection:turn1.actions, parameters:turn1.params, result:turn0.kind, result:turn1.kind
- improved E-follow-014: fail, selection:turn0.actions, selection:turn1.actions, parameters:turn1.params, result:turn0.kind, result:turn1.kind, result:turn1.step.M06.A01.succeeded, state:state1.sql.value, state:state3.rowCounts, confirmation:turn1.confirm.approve
- improved E-follow-015: fail, selection:turn0.actions, result:turn0.kind, result:turn1.kind, confirmation:turn1.confirm.decline
- improved E-follow-016: fail, selection:turn0.actions, result:turn0.kind, state:state1.rowCounts, confirmation:turn0.confirm.approve_twice
- improved E-follow-017: fail, selection:turn1.actions, parameters:turn1.params, result:turn1.kind
- improved E-multi-007: fail, selection:turn0.actions, result:turn0.kind, result:turn0.step.M26.A03.succeeded
- improved E-multi-013: fail, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, state:state1.sql.value, state:state2.rowCounts
- improved E-multi-014: fail, selection:turn0.actions, parameters:turn0.params

## Limitations

- The model is real, so selection and parameter accuracy include model quality. Scenario assertions were written against scripted plans; a mock-only assertion (script.consumed) is not applied live.
- Wall-clock time includes provider network and model time. Time spent waiting for --max-rpm or a run-wide rate-limit pause is removed from the timings and reported as queue wait.
- Tokens come from the ledger (provider-reported usage). Cost is those tokens times the ASK_AI_PRICE_* list rates. It is not billing data, and a free-tier project is billed $0.
- Infra failures (quota, rate limit, timeout, provider down) are not task failures. They are left out of quality rates and latency, and their cost stays in total spend. A scenario with an infra failure on one path is left out on both paths.
- Cold runs only: every scenario boots a fresh app. Provider-side prompt caching is reported through measured cache tokens.
- Seeds are best effort: the dataset fixes clocks and ids, but providers may not honour a sampling seed, so repeat runs can differ.
- The targets in docs/benchmarks/targets.json are unchanged. Their cost reference is not used: live cost uses the provider config pricing.
