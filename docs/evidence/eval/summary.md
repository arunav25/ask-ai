# Evaluation summary

**MOCK-LLM CHECK, NOT A LIVE BENCHMARK**

Provider: mock. Dataset 1.0.0, revision 1. The planner output is scripted, so this checks the executor, validator, policy and state handling. It does not measure model quality.

- Scenarios: 168 (pass 168, fail 0, error 0)
- Selection: 100.0% (168/168)
- Parameters: 100.0% (140/140)
- Task success: 100.0% (168/168)
- Final state: 100.0% (168/168)
- Unconfirmed sensitive mutations: 0
- Latency: unmeasured
- Cost: unmeasured
- Mock-derived tokens (character based, not billing data): 185 calls, 375354 in, 5848 out

## By case type

| Case type | Task success | Selection | Parameters |
| --- | --- | --- | --- |
| ambiguous | 100.0% (15/15) | 100.0% (15/15) | undefined |
| direct | 100.0% (82/82) | 100.0% (82/82) | 100.0% (82/82) |
| failure | 100.0% (14/14) | 100.0% (14/14) | 100.0% (14/14) |
| follow_up | 100.0% (17/17) | 100.0% (17/17) | 100.0% (28/28) |
| indirect | 100.0% (12/12) | 100.0% (12/12) | 100.0% (12/12) |
| multi_step | 100.0% (15/15) | 100.0% (15/15) | 100.0% (4/4) |
| unsupported | 100.0% (13/13) | 100.0% (13/13) | undefined |

## By split

| Split | Task success | Selection | Parameters |
| --- | --- | --- | --- |
| dev | 100.0% (138/138) | 100.0% (138/138) | 100.0% (110/110) |
| heldout | 100.0% (30/30) | 100.0% (30/30) | 100.0% (30/30) |

## By complexity

| Complexity | Task success | Selection | Parameters |
| --- | --- | --- | --- |
| complex | 100.0% (33/33) | 100.0% (33/33) | 100.0% (33/33) |
| direct | 100.0% (135/135) | 100.0% (135/135) | 100.0% (107/107) |

## Failures

None.
