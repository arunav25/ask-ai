# Benchmark report

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK**

Mock provider. The planner is scripted and timings are mock compute only. This is not a claim about live performance.

Dataset 1.0.0 revision 1. Provider mock. Git 12b7597b7fb67122aa224bea8c59cd811f74f1d5. Targets file docs/benchmarks/targets.json (blob d30a1c7ffade3af636888ee42b6aba65b28cd6ed, first commit 9ff3641f5285e6166dc7e7b5052fbdd7ae588a1e). Node v22.24.0, darwin arm64, Apple M3 Pro x11, region n/a (local), concurrency 1, repetitions 1, timeout 20000 ms, cache cold: a fresh app and data dir per scenario. Model mock. Pricing USD per million tokens (input 3, output 15, cache read 0.3, cache write 3.75), source https://docs.claude.com/en/docs/about-claude/pricing, as of 2026-12-20. Command: `npm run bench -- --provider mock --out docs/evidence/bench --publish`.

## Mock results

### Latency (machine dependent: milliseconds from one host, mock compute only)

p50 / p95 in ms. n counts every sample. A timeout stays in n and in the distribution.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
| baseline | direct | first useful response | 135 | 5.0 / 7.0 | 0 | 6 |
| baseline | direct | completion | 135 | 6.5 / 8.7 | 0 | 0 |
| baseline | complex | first useful response | 34 | 4.0 / 7.0 | 0 | 0 |
| baseline | complex | completion | 34 | 7.7 / 12.3 | 0 | 0 |
| improved | direct | first useful response | 135 | 10.0 / 12.0 | 0 | 6 |
| improved | direct | completion | 135 | 11.3 / 13.2 | 0 | 0 |
| improved | complex | first useful response | 34 | 10.0 / 11.0 | 0 | 0 |
| improved | complex | completion | 34 | 12.8 / 17.2 | 0 | 0 |

### Tokens, calls and spend (mock-derived estimate, not billing)

| Measure | baseline | improved |
| --- | ---: | ---: |
| Scenarios | 169 | 169 |
| Requests (chat messages) | 188 | 188 |
| Model calls | 188 | 188 |
| Retries | 7 | 7 |
| Input tokens | 383861 | 244520 |
| Cached tokens (read / write) | 0 / 0 | 0 / 0 |
| Output tokens | 6100 | 6100 |
| Total spend | $1.243083 | $0.825060 |
| Cost per request | $0.006612 | $0.004389 |
| Cost per successful task | $0.007356 | $0.004882 |

Input tokens, relative change: -36.3%. Cost reduction per successful task: 33.6%. Cost per success is total spend, failures included, divided by successes.

### Quality

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
| Selection | 100.0% (169/169) | 100.0% (169/169) | 0.0 |
| Parameters | 100.0% (141/141) | 100.0% (141/141) | 0.0 |
| Final state | 100.0% (169/169) | 100.0% (169/169) | 0.0 |
| Task success | 100.0% (169/169) | 100.0% (169/169) | 0.0 |
| Unconfirmed sensitive mutations | 0 | 0 |  |

Counts per path (pass / fail / error / timeout): baseline 169 / 0 / 0 / 0, improved 169 / 0 / 0 / 0. Same status and tokens in every repetition: baseline true, improved true.

### Targets

Latency rows use mock compute seconds. They do not prove live latency. Smoke coverage is read from docs/evidence/smoke-actions/report.json.

| Target | Goal | Basis | baseline | improved |
| --- | --- | --- | --- | --- |
| Direct p95 first useful response | < 2.000 s | mock-compute | 0.007 s met | 0.012 s met |
| Direct p95 completion | < 4.000 s | mock-compute | 0.009 s met | 0.013 s met |
| Complex p95 first useful response | < 3.000 s | mock-compute | 0.007 s met | 0.011 s met |
| Complex p95 completion | < 12.000 s | mock-compute | 0.012 s met | 0.017 s met |
| Action selection accuracy | ≥ 95.0% | mock-derived | 100.0% met | 100.0% met |
| Parameter accuracy | ≥ 95.0% | mock-derived | 100.0% met | 100.0% met |
| End-to-end task success | ≥ 90.0% | mock-derived | 100.0% met | 100.0% met |
| Smoke-test coverage | ≥ 500 | smoke-report | n/a | 500 met |
| Unconfirmed sensitive mutations | == 0 | eval-check | 0 met | 0 met |
| Reduction in cost per successful task versus baseline | ≥ 30.0% | mock-derived | n/a | 33.6% met |

### Missed targets

None.

### Regressions (improved versus baseline)

- direct_p95_first (latency): 7 ms to 12 ms
- direct_p95_completion (latency): 8.7 ms to 13.2 ms
- complex_p95_first (latency): 7 ms to 11 ms
- complex_p95_completion (latency): 12.3 ms to 17.2 ms

### Failures

None.

## Live results

unmeasured. This is the mock report. Live runs are reported separately: docs/evidence/bench-live/ and the Live tab of the Benchmarks page.

## Limitations

- The planner is scripted. Selection and parameter accuracy measure the shortlist, the plan validator and the executor, not model quality.
- Timings are mock compute only. They have no model time, so latency targets say nothing about live latency.
- Tokens are character-based estimates (mock-derived). Cost is an estimate from those tokens and the recorded rates, not billing data.
- Cold runs only: every scenario boots a fresh app, so caches start empty. Warm runs are not measured.
- One machine, one process, concurrency 1. Timings depend on the host and are not compared byte for byte.
- The dataset has 168 scenarios. The 200 to 250 aim is open.
- This report has no live figures. Live runs are in docs/evidence/bench-live/ and on the Live tab of the Benchmarks page.
