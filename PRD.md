# Ask AI | Product requirements

Build a conversational assistant that completes work across a simulated CRM. Users describe a goal, refine it in chat and see what changed. Give **latency, cost and quality equal weight**.

**Start here.** Read [ENGINEERING.md](ENGINEERING.md) for implementation guidance and [TODO.md](TODO.md) for the work sequence and complete action catalog. Keep these files together. Follow the repository's own instructions. Use the IDs below to connect requirements, tests and evidence.

## Scope and precedence

This document consolidates the HighLevel Ask AI Framework brief and the 50-module action reference. R01–R14 capture the required outcomes. The catalog in TODO.md supplies the exact scope for this project. It describes a simulated platform and makes no claims about live HighLevel APIs. Engineering defaults, numerical targets and optional extensions are project choices. Preserve the required outcomes if a design choice changes.

## Product contract

| ID | Requirement | Acceptance evidence |
| --- | --- | --- |
| R01 | Build a Node.js backend and Vue.js chat as the primary interface. Choose an LLM provider and any appropriate agent libraries. | A user can complete a real conversational turn through the UI, backend, model and executable tools. |
| R02 | Register 50 realistic modules with exactly 10 meaningful actions each. Make all 500 searchable by name and purpose. Each entry has a name, description, typed input schema, output schema and handler. | A manifest check validates every ID and schema. A temporary test module registers without editing the core agent. |
| R03 | Use synthetic data and stateful mock handlers. Support reads, searches, creation, updates and cross-module joins. Return meaningful results, validate inputs and persist mutations. | Seed and reset produce repeatable records. Independent reads confirm changes. Empty results and invalid inputs are distinguishable. |
| R04 | Understand direct commands, indirect goals, paraphrases and typos. Select the right modules, actions, entities and arguments despite similar names. Avoid hardcoded mappings from examples. | Unseen phrasings and near-neighbor actions are tested against expected choices and parameters. |
| R05 | Maintain multi-turn context including selected entities, filters, prior outputs and task progress. Clarify only missing or ambiguous essentials. | A follow-up changes the right records or pending plan without asking again for known facts. |
| R06 | Plan and execute dependent steps across modules. Use earlier results to apply filters, exclusions and conditions before acting. | Traces and final-state assertions show eligible records changed and excluded records stayed untouched. |
| R07 | Confirm destructive, bulk and externally visible operations before execution, including simulated operations. | The user sees the action and scope. Declining leaves state unchanged. Only the confirmed scope executes. |
| R08 | Show useful progress and a clear outcome grounded in actual execution. Distinguish completed, failed and pending work. Handle unsupported requests honestly. | The UI reports verified counts, remaining work and actionable errors. Unsupported requests produce no invented result. |
| R09 | Provide at least 100 reproducible scenarios covering all 50 modules and all seven case types below. Include expected outcomes and executable assertions. Separately smoke-test all 500 handlers. | Dataset, runner, module coverage, handler-level report and execution traces are available. |
| R10 | Declare targets before benchmarking. Measure latency, cost and quality for a simple baseline and improved approach on the same scenarios. | A reproducible report includes the full measurement contract below, failures, missed targets and trade-offs. |
| R11 | Deliver a working GitHub repository with the complete implementation, synthetic fixtures, seed/reset process and local installation instructions including environment variables. | A clean checkout can be configured, seeded, run, tested and reset using the README. |
| R12 | Explain architecture and agent design, catalog, schemas, registration, tool selection, context, execution, real versus mocked components, evaluation reproduction, trade-offs, limitations and growth beyond 500 actions. | The README covers each topic and points to runnable commands and evidence. |
| R13 | Provide a 2–5 minute demo video covering all six items below. | The recording shows the working application and measured results. |
| R14 | Submit the GitHub repository, README, demo video, evaluation dataset and benchmark report. Include the evaluation suite and execution traces in the project. | A reviewer can access each artifact and reproduce the reported comparison. |

## Representative acceptance journeys

These examples define behavior. Vary names, wording, dates, channels and record combinations in tests. Use synthetic fixtures with both eligible and excluded records.

| ID | User goal | Expected behavior |
| --- | --- | --- |
| J1 | “Create a contact named Sarah with this email address.” | Use the supplied email or ask for it if absent. Create one contact. In the owner variant, resolve the requested owner and assign the new contact using its returned ID. |
| J2 | “I keep forgetting to follow up with new leads. Help me stay on top of them.” | Establish the intended audience and timing. For leads gone quiet, search leads and conversations. Offer a concrete plan and create the approved follow-up tasks. |
| J3 | Find new leads without booked appointments and create tasks. | Search relevant contacts or linked leads, check appointments, exclude booked records, confirm the batch and summarize created tasks. |
| J4 | Find last week's leads who have not replied, skip booked appointments, assign available sales reps and create tasks. | Combine lead, conversation, appointment and rep data. Assign only eligible leads. Link each task to its lead and owner. Report unassigned cases. |
| J5 | “Only include leads from the Facebook campaign, and make those tasks due tomorrow.” | Apply to J4. Preserve earlier exclusions. Refine a pending plan or identify tasks from the completed run. Clarify any requested reversal of prior writes. Avoid duplicates. |
| J6 | Draft reminders for unpaid invoices more than 15 days overdue, skipping customers reminded this week. | Check invoice status, customer-level email history and template rendering. Exactly 15 days is excluded. Verify drafts exist and no message was sent. |
| J7 | Two records match, a tool fails, or the requested capability is unavailable. | Ask a precise question, report partial completion, or explain the capability gap as appropriate. Preserve confirmed successes and avoid unrelated writes. |

## Measurement contract

- **Coverage.** Include direct, indirect, multi-step, follow-up, ambiguous, unsupported and failure cases. Verify chosen actions, argument values, actual outputs and final state. Include negative assertions for records that must remain unchanged.
- **Latency.** Report p50 and p95 for time to first useful response and end-to-end completion, separately for direct and complex requests. Loading indicators do not qualify.
- **Cost.** Capture input and output tokens, model calls and estimated model/API spend per request and per successful task, including retries. Document model, pricing assumptions, cache behavior and test conditions.
- **Quality.** Report correct action selection, parameter accuracy and end-to-end task success. Explain final-state discrepancies even when the text appeared correct.
- **Comparison.** Show both approaches on the same task set. Discuss speed and cost gains or regressions, effects on quality, failed scenarios and missed targets. Keep unmeasured values explicitly marked.

## Demo and release review

The video must show a completed direct request, correctly interpreted indirect intent, a workflow spanning at least three modules, a follow-up changing earlier work, ambiguity or a tool failure handled appropriately, and benchmark results for all three dimensions.

Review the release for agent planning and completion, correct tool use and recovery, measured latency, cost per successful task, useful progress and confirmations, full catalog coverage, reproducibility and maintainable modular code. Local setup is required. Hosting, live business integrations and a benchmark dashboard are optional.
