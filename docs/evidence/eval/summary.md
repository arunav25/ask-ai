# Evaluation summary

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK**

Provider: mock. Dataset 1.0.0, revision 1. The planner output is scripted, so this checks the executor, validator, policy and state handling. It does not measure model quality.

- Scenarios: 169 (pass 169, fail 0, error 0)
- Selection: 100.0% (169/169)
- Parameters: 100.0% (143/143)
- Task success: 100.0% (169/169)
- Final state: 100.0% (169/169)
- Unconfirmed sensitive mutations: 0
- Latency: unmeasured
- Cost: unmeasured
- Mock-derived tokens (character based, not billing data): 188 calls, 383735 in, 6264 out

## By case type

| Case type | Task success | Selection | Parameters |
| --- | --- | --- | --- |
| ambiguous | 100.0% (15/15) | 100.0% (15/15) | undefined |
| direct | 100.0% (82/82) | 100.0% (82/82) | 100.0% (82/82) |
| failure | 100.0% (14/14) | 100.0% (14/14) | 100.0% (14/14) |
| follow_up | 100.0% (17/17) | 100.0% (17/17) | 100.0% (28/28) |
| indirect | 100.0% (12/12) | 100.0% (12/12) | 100.0% (12/12) |
| multi_step | 100.0% (16/16) | 100.0% (16/16) | 100.0% (7/7) |
| unsupported | 100.0% (13/13) | 100.0% (13/13) | undefined |

## By split

| Split | Task success | Selection | Parameters |
| --- | --- | --- | --- |
| dev | 100.0% (139/139) | 100.0% (139/139) | 100.0% (113/113) |
| heldout | 100.0% (30/30) | 100.0% (30/30) | 100.0% (30/30) |

## By complexity

| Complexity | Task success | Selection | Parameters |
| --- | --- | --- | --- |
| complex | 100.0% (34/34) | 100.0% (34/34) | 100.0% (36/36) |
| direct | 100.0% (135/135) | 100.0% (135/135) | 100.0% (107/107) |

## Failures

None.
