# Ask AI backlog

SuperPlane tasks in the Ask AI workspace (NEWWC) are created as Drafts from these files and dispatched in dependency order. One task, one PR.

| Task | Title | Depends on |
| --- | --- | --- |
| T01 | Foundation: Node backend, Vue chat, storage, mock LLM, factory contract ([file](T01-foundation.md)) | — |
| T02 | Action registry, schema validation and catalog manifest check ([file](T02.md)) | T01 |
| T03 | Core domain data model, migrations and synthetic CRM fixtures ([file](T03.md)) | T01 |
| T04 | LLM provider adapter: Anthropic provider, scripted mock, usage and cost accounting ([file](T04.md)) | T01 |
| T05 | Catalog batch A: CRM core modules M01–M10 ([file](T05.md)) | T02, T03 |
| T06 | Agent core v1: context, baseline retrieval, planning, execution, reporting; J1 end to end ([file](T06.md)) | T04, T05 |
| T07 | Confirmation and mutation safeguards ([file](T07.md)) | T06 |
| T08 | Catalog batch B: communications M11–M14 and J6 ([file](T08.md)) | T06, T07 |
| T09 | Catalog batch C: campaigns and automation M15–M19 ([file](T09.md)) | T02, T03 |
| T10 | Catalog batch D: scheduling M20–M24 and J3 ([file](T10.md)) | T06, T07 |
| T11 | Catalog batch E: commerce M25–M34 ([file](T11.md)) | T02, T03 |
| T12 | Catalog batch F: websites and content M35–M39 ([file](T12.md)) | T02, T03 |
| T13 | Catalog batch G: learning and community M40–M46 ([file](T13.md)) | T02, T03 |
| T14 | Catalog batch H: administration and reporting M47–M50 ([file](T14.md)) | T02, T03 |
| T15 | Multi-step journeys J2, J4, J5: follow-ups, rep assignment, plan refinement ([file](T15.md)) | T07, T08, T10, T14 |
| T16 | J7 and failure recovery: ambiguity, tool failures, partial success, idempotency, isolation ([file](T16.md)) | T15 |
| T17 | Improved retrieval and execution efficiency ([file](T17.md)) | T06, T08, T09, T10, T11, T12, T13, T14 |
| T18 | Chat frontend experience ([file](T18.md)) | T07 |
| T19 | Complete catalog coverage gate and 500-handler smoke suite ([file](T19.md)) | T05, T08, T09, T10, T11, T12, T13, T14 |
| T20 | Evaluation framework and scenario dataset (≥100 scenarios) ([file](T20.md)) | T16, T19 |
| T21 | Benchmarks: targets, baseline vs improved, latency/cost/quality report and /benchmarks ([file](T21.md)) | T17, T20 |
| T22 | Browser QA suite for J1–J7 ([file](T22.md)) | T16, T18 |
| T23 | Security hardening and regression tests ([file](T23.md)) | T16 |
| T24 | Documentation: README R12 topics and docs/ ([file](T24.md)) | T21 |
| T25 | Demo preparation (R13) ([file](T25.md)) | T21, T22 |
| T26 | Final independent acceptance audit R01–R14 ([file](T26.md)) | All previous tasks |

Parallel-safe groups once their dependencies merge: T02/T03/T04 after T01; T09, T11, T12, T13, T14 after T02+T03 (separate modules, separate migrations: rebase before merge); T18 alongside T08/T10 after T07.
