# Benchmark report

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK**

Mock provider. The planner is scripted and timings are mock compute only. This is not a claim about live performance.

Dataset 1.0.0 revision 1. Provider mock. Git 8509d108e99200c2df552343a6ef8176017c04c4. Targets file docs/benchmarks/targets.json (blob d30a1c7ffade3af636888ee42b6aba65b28cd6ed, first commit 8509d108e99200c2df552343a6ef8176017c04c4). Node v22.24.0, linux arm64, unknown x11, region n/a (local), concurrency 1, repetitions 1, timeout 20000 ms, cache cold: a fresh app and data dir per scenario. Model mock. Pricing USD per million tokens (input 3, output 15, cache read 0.3, cache write 3.75), source https://docs.claude.com/en/docs/about-claude/pricing, as of 2026-12-20. Command: `npm run bench -- --provider mock --out docs/evidence/bench --publish`.

## Mock results

### Latency (machine dependent: milliseconds from one host, mock compute only)

p50 / p95 in ms. n counts every sample. A timeout stays in n and in the distribution.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
| baseline | direct | first useful response | 135 | 9.0 / 20.0 | 0 | 6 |
| baseline | direct | completion | 135 | 17.0 / 44.1 | 0 | 0 |
| baseline | complex | first useful response | 34 | 7.0 / 18.0 | 0 | 0 |
| baseline | complex | completion | 34 | 17.3 / 78.4 | 0 | 0 |
| improved | direct | first useful response | 135 | 17.0 / 48.0 | 0 | 6 |
| improved | direct | completion | 135 | 24.8 / 71.9 | 0 | 0 |
| improved | complex | first useful response | 34 | 31.0 / 58.0 | 0 | 3 |
| improved | complex | completion | 34 | 54.7 / 95.8 | 0 | 0 |

### Tokens, calls and spend (mock-derived estimate, not billing)

| Measure | baseline | improved |
| --- | ---: | ---: |
| Scenarios | 169 | 169 |
| Requests (chat messages) | 188 | 188 |
| Model calls | 188 | 185 |
| Retries | 7 | 8 |
| Input tokens | 383735 | 239666 |
| Cached tokens (read / write) | 0 / 0 | 0 / 0 |
| Output tokens | 6264 | 6087 |
| Total spend | $1.245165 | $0.810303 |
| Cost per request | $0.006623 | $0.004310 |
| Cost per successful task | $0.007368 | $0.004911 |

Input tokens, relative change: -37.5%. Cost reduction per successful task: 33.3%. Cost per success is total spend, failures included, divided by successes.

### Quality

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
| Selection | 100.0% (169/169) | 97.6% (165/169) | -2.4 |
| Parameters | 100.0% (143/143) | 97.9% (140/143) | -2.1 |
| Final state | 100.0% (169/169) | 98.8% (167/169) | -1.2 |
| Task success | 100.0% (169/169) | 97.6% (165/169) | -2.4 |
| Unconfirmed sensitive mutations | 0 | 0 |  |

Counts per path (pass / fail / error / timeout): baseline 169 / 0 / 0 / 0, improved 165 / 4 / 0 / 0. Same status and tokens in every repetition: baseline true, improved true.

### Targets

Latency rows use mock compute seconds. They do not prove live latency. Smoke coverage is read from docs/evidence/smoke-actions/report.json.

| Target | Goal | Basis | baseline | improved |
| --- | --- | --- | --- | --- |
| Direct p95 first useful response | < 2.000 s | mock-compute | 0.020 s met | 0.048 s met |
| Direct p95 completion | < 4.000 s | mock-compute | 0.044 s met | 0.072 s met |
| Complex p95 first useful response | < 3.000 s | mock-compute | 0.018 s met | 0.058 s met |
| Complex p95 completion | < 12.000 s | mock-compute | 0.078 s met | 0.096 s met |
| Action selection accuracy | ≥ 95.0% | mock-derived | 100.0% met | 97.6% met |
| Parameter accuracy | ≥ 95.0% | mock-derived | 100.0% met | 97.9% met |
| End-to-end task success | ≥ 90.0% | mock-derived | 100.0% met | 97.6% met |
| Smoke-test coverage | ≥ 500 | smoke-report | n/a | 500 met |
| Unconfirmed sensitive mutations | == 0 | eval-check | 0 met | 0 met |
| Reduction in cost per successful task versus baseline | ≥ 30.0% | mock-derived | n/a | 33.3% met |

### Missed targets

None.

### Regressions (improved versus baseline)

- E-multi-005 (task): pass to fail
- E-multi-006 (task): pass to fail
- E-multi-013 (task): pass to fail
- E-multi-016 (task): pass to fail
- direct_p95_first (latency): 20 ms to 48 ms
- direct_p95_completion (latency): 44.1 ms to 71.9 ms
- complex_p95_first (latency): 18 ms to 58 ms
- complex_p95_completion (latency): 78.4 ms to 95.8 ms

### Failures

- improved E-multi-005: fail, error:turn0.http, selection:turn0.actions, result:turn0.kind, result:turn0.step.M17.A03.succeeded, result:turn0.step.M18.A03.succeeded
- improved E-multi-006: fail, error:turn0.http, selection:turn0.actions, result:turn0.kind, result:turn0.step.M21.A03.succeeded, result:turn0.step.M22.A02.succeeded
- improved E-multi-013: fail, error:turn0.http, selection:turn0.actions, parameters:turn0.params, result:turn0.kind, state:state1.sql.value, state:state2.rowCounts
- improved E-multi-016: fail, error:turn2.http, selection:turn1.actions, parameters:turn1.params, selection:turn2.actions, parameters:turn2.params, result:turn1.kind, result:turn1.step.M13.A01.succeeded, result:turn2.kind, state:state1.sql.value, state:state5.sql.value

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
