# Benchmark targets

Status: proposed. Dataset 1.0.0, revision 1. These are proposed project targets from ENGINEERING.md "Predeclare targets". They are not measured results. This file was committed before any benchmark run. The machine-readable copy is `targets.json`.

| Id | Metric | Target |
| --- | --- | ---: |
| direct_p95_first | Direct p95 first useful response | < 2 s |
| direct_p95_completion | Direct p95 completion | < 4 s |
| complex_p95_first | Complex p95 first useful response | < 3 s |
| complex_p95_completion | Complex p95 completion | < 12 s |
| selection_accuracy | Action selection accuracy | ≥ 95% |
| parameter_accuracy | Parameter accuracy | ≥ 95% |
| task_success | End-to-end task success | ≥ 90% |
| smoke_coverage | Smoke-test coverage | 500/500 |
| unconfirmed_sensitive | Unconfirmed sensitive mutations | 0 |
| cost_reduction_vs_baseline | Reduction in cost per successful task versus baseline | ≥ 30% |

Pricing: USD per million tokens, input 3, output 15, cache read 0.3, cache write 3.75. Source https://docs.claude.com/en/docs/about-claude/pricing, as of 2026-12-20.

## Change history

A changed target needs a row here and in `targets.json` `history`, with the reason and the dataset revision.

| Date | Target | From | To | Reason | Dataset revision |
| --- | --- | --- | --- | --- | --- |
