# Benchmark report

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK**

Mock provider. The planner is scripted and timings are mock compute only. This is not a claim about live performance.

Dataset 1.0.0 revision 1. Provider mock. Git 3bc0b60bb73801109a32d263ff5d65365b18fb19. Targets file docs/benchmarks/targets.json (blob d30a1c7ffade3af636888ee42b6aba65b28cd6ed, first commit 9ff3641f5285e6166dc7e7b5052fbdd7ae588a1e). Node v22.24.0, darwin arm64, Apple M3 Pro x11, region n/a (local), concurrency 1, repetitions 1, timeout 20000 ms, cache cold: a fresh app and data dir per scenario. Model mock. Pricing USD per million tokens (input 3, output 15, cache read 0.3, cache write 3.75), source https://docs.claude.com/en/docs/about-claude/pricing, as of 2026-12-20. Command: `npm run bench -- --provider mock --out docs/evidence/bench --publish`.

## Mock results

### Latency (machine dependent: milliseconds from one host, mock compute only)

p50 / p95 in ms. n counts every sample. A timeout stays in n and in the distribution.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
| baseline | direct | first useful response | 135 | 6.0 / 11.0 | 0 | 6 |
| baseline | direct | completion | 135 | 8.2 / 14.5 | 0 | 0 |
| baseline | complex | first useful response | 33 | 6.0 / 9.0 | 0 | 0 |
| baseline | complex | completion | 33 | 9.9 / 15.8 | 0 | 0 |
| improved | direct | first useful response | 135 | 12.0 / 16.0 | 0 | 6 |
| improved | direct | completion | 135 | 14.0 / 19.3 | 0 | 0 |
| improved | complex | first useful response | 33 | 11.0 / 13.0 | 0 | 0 |
| improved | complex | completion | 33 | 14.7 / 21.7 | 0 | 0 |

### Tokens, calls and spend (mock-derived estimate, not billing)

| Measure | baseline | improved |
| --- | ---: | ---: |
| Scenarios | 168 | 168 |
| Requests (chat messages) | 185 | 185 |
| Model calls | 185 | 185 |
| Retries | 7 | 7 |
| Input tokens | 375354 | 238578 |
| Cached tokens (read / write) | 0 / 0 | 0 / 0 |
| Output tokens | 5848 | 5848 |
| Total spend | $1.213782 | $0.803454 |
| Cost per request | $0.006561 | $0.004343 |
| Cost per successful task | $0.007225 | $0.004782 |

Input tokens, relative change: -36.4%. Cost reduction per successful task: 33.8%. Cost per success is total spend, failures included, divided by successes.

### Quality

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
| Selection | 100.0% (168/168) | 100.0% (168/168) | 0.0 |
| Parameters | 100.0% (140/140) | 100.0% (140/140) | 0.0 |
| Final state | 100.0% (168/168) | 100.0% (168/168) | 0.0 |
| Task success | 100.0% (168/168) | 100.0% (168/168) | 0.0 |
| Unconfirmed sensitive mutations | 0 | 0 |  |

Counts per path (pass / fail / error / timeout): baseline 168 / 0 / 0 / 0, improved 168 / 0 / 0 / 0. Same status and tokens in every repetition: baseline true, improved true.

### Targets

Latency rows use mock compute seconds. They do not prove live latency. Smoke coverage is read from docs/evidence/smoke-actions/report.json.

| Target | Goal | Basis | baseline | improved |
| --- | --- | --- | --- | --- |
| Direct p95 first useful response | < 2.000 s | mock-compute | 0.011 s met | 0.016 s met |
| Direct p95 completion | < 4.000 s | mock-compute | 0.015 s met | 0.019 s met |
| Complex p95 first useful response | < 3.000 s | mock-compute | 0.009 s met | 0.013 s met |
| Complex p95 completion | < 12.000 s | mock-compute | 0.016 s met | 0.022 s met |
| Action selection accuracy | ≥ 95.0% | mock-derived | 100.0% met | 100.0% met |
| Parameter accuracy | ≥ 95.0% | mock-derived | 100.0% met | 100.0% met |
| End-to-end task success | ≥ 90.0% | mock-derived | 100.0% met | 100.0% met |
| Smoke-test coverage | ≥ 500 | smoke-report | n/a | 500 met |
| Unconfirmed sensitive mutations | == 0 | eval-check | 0 met | 0 met |
| Reduction in cost per successful task versus baseline | ≥ 30.0% | mock-derived | n/a | 33.8% met |

### Missed targets

None.

### Regressions (improved versus baseline)

- direct_p95_first (latency): 11 ms to 16 ms
- direct_p95_completion (latency): 14.5 ms to 19.3 ms
- complex_p95_first (latency): 9 ms to 13 ms
- complex_p95_completion (latency): 15.8 ms to 21.7 ms

### Failures

None.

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
