# Benchmark report

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK**

Mock provider. The planner is scripted and timings are mock compute only. This is not a claim about live performance.

Dataset 1.0.0 revision 1. Provider mock. Git c8940025d4c31b63757fcd1287bd9ec68eb4f12c. Targets file docs/benchmarks/targets.json (blob d30a1c7ffade3af636888ee42b6aba65b28cd6ed, first commit 9ff3641f5285e6166dc7e7b5052fbdd7ae588a1e). Node v22.24.0, linux arm64, unknown x11, region n/a (local), concurrency 1, repetitions 1, timeout 20000 ms, cache cold: a fresh app and data dir per scenario. Model mock. Pricing USD per million tokens (input 3, output 15, cache read 0.3, cache write 3.75), source https://docs.claude.com/en/docs/about-claude/pricing, as of 2026-12-20. Command: `npm run bench -- --provider mock --out docs/evidence/bench --publish`.

## Mock results

### Latency (machine dependent: milliseconds from one host, mock compute only)

p50 / p95 in ms. n counts every sample. A timeout stays in n and in the distribution.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
| baseline | direct | first useful response | 135 | 5.0 / 10.0 | 0 | 6 |
| baseline | direct | completion | 135 | 11.8 / 19.3 | 0 | 0 |
| baseline | complex | first useful response | 33 | 4.0 / 9.0 | 0 | 0 |
| baseline | complex | completion | 33 | 12.4 / 18.4 | 0 | 0 |
| improved | direct | first useful response | 135 | 11.0 / 15.0 | 0 | 6 |
| improved | direct | completion | 135 | 17.6 / 22.6 | 0 | 0 |
| improved | complex | first useful response | 33 | 11.0 / 15.0 | 0 | 3 |
| improved | complex | completion | 33 | 19.5 / 25.7 | 0 | 0 |

### Tokens, calls and spend (mock-derived estimate, not billing)

| Measure | baseline | improved |
| --- | ---: | ---: |
| Scenarios | 168 | 168 |
| Requests (chat messages) | 185 | 185 |
| Model calls | 185 | 182 |
| Retries | 7 | 7 |
| Input tokens | 375354 | 234693 |
| Cached tokens (read / write) | 0 / 0 | 0 / 0 |
| Output tokens | 5848 | 5671 |
| Total spend | $1.213782 | $0.789144 |
| Cost per request | $0.006561 | $0.004266 |
| Cost per successful task | $0.007225 | $0.004783 |

Input tokens, relative change: -37.5%. Cost reduction per successful task: 33.8%. Cost per success is total spend, failures included, divided by successes.

### Quality

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
| Selection | 100.0% (168/168) | 98.2% (165/168) | -1.8 |
| Parameters | 100.0% (140/140) | 99.3% (139/140) | -0.7 |
| Final state | 100.0% (168/168) | 99.4% (167/168) | -0.6 |
| Task success | 100.0% (168/168) | 98.2% (165/168) | -1.8 |
| Unconfirmed sensitive mutations | 0 | 0 |  |

Counts per path (pass / fail / error / timeout): baseline 168 / 0 / 0 / 0, improved 165 / 3 / 0 / 0. Same status and tokens in every repetition: baseline true, improved true.

### Targets

Latency rows use mock compute seconds. They do not prove live latency. Smoke coverage is read from docs/evidence/smoke-actions/report.json.

| Target | Goal | Basis | baseline | improved |
| --- | --- | --- | --- | --- |
| Direct p95 first useful response | < 2.000 s | mock-compute | 0.010 s met | 0.015 s met |
| Direct p95 completion | < 4.000 s | mock-compute | 0.019 s met | 0.023 s met |
| Complex p95 first useful response | < 3.000 s | mock-compute | 0.009 s met | 0.015 s met |
| Complex p95 completion | < 12.000 s | mock-compute | 0.018 s met | 0.026 s met |
| Action selection accuracy | ≥ 95.0% | mock-derived | 100.0% met | 98.2% met |
| Parameter accuracy | ≥ 95.0% | mock-derived | 100.0% met | 99.3% met |
| End-to-end task success | ≥ 90.0% | mock-derived | 100.0% met | 98.2% met |
| Smoke-test coverage | ≥ 500 | smoke-report | n/a | 500 met |
| Unconfirmed sensitive mutations | == 0 | eval-check | 0 met | 0 met |
| Reduction in cost per successful task versus baseline | ≥ 30.0% | mock-derived | n/a | 33.8% met |

### Missed targets

None.

### Regressions (improved versus baseline)

- E-multi-005 (task): pass to fail
- E-multi-006 (task): pass to fail
- E-multi-013 (task): pass to fail
- direct_p95_first (latency): 10 ms to 15 ms
- direct_p95_completion (latency): 19.3 ms to 22.6 ms
- complex_p95_first (latency): 9 ms to 15 ms
- complex_p95_completion (latency): 18.4 ms to 25.7 ms

### Failures

- improved E-multi-005: fail, error:turn0.http, selection:turn0.actions, result:turn0.kind, result:turn0.step.M17.A03.succeeded, result:turn0.step.M18.A03.succeeded
- improved E-multi-006: fail, error:turn0.http, selection:turn0.actions, result:turn0.kind, result:turn0.step.M21.A03.succeeded, result:turn0.step.M22.A02.succeeded
- improved E-multi-013: fail, error:turn0.http, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, state:state1.sql.value, state:state2.rowCounts

## Live results

unmeasured. No live budget was authorized. Every live value is unmeasured.

## Limitations

- The planner is scripted. Selection and parameter accuracy measure the shortlist, the plan validator and the executor, not model quality.
- Timings are mock compute only. They have no model time, so latency targets say nothing about live latency.
- Tokens are character-based estimates (mock-derived). Cost is an estimate from those tokens and the recorded rates, not billing data.
- Cold runs only: every scenario boots a fresh app, so caches start empty. Warm runs are not measured.
- One machine, one process, concurrency 1. Timings depend on the host and are not compared byte for byte.
- The dataset has 168 scenarios. The 200 to 250 aim is open.
- Live results are unmeasured. A live run needs a budget the user states.
