# Architecture

How Ask AI is built, what is real and what is mocked, and where each claim is checked. For the agent stages in detail see [AGENT.md](AGENT.md). The product contract is [PRD.md](../PRD.md) and the engineering defaults are [ENGINEERING.md](../ENGINEERING.md).

## Overview

```mermaid
flowchart LR
  UI[Vue chat] --> HTTP[HTTP and SSE]
  HTTP --> Agent
  subgraph Agent
    direction LR
    C[context] --> R[retrieval] --> P[plan: one model call] --> V[validate] --> G[confirm gate] --> E[execute] --> Rp[report]
  end
  P --> LLM[LLM adapter: mock or anthropic]
  E --> Reg[Registry and dispatcher]
  Reg --> H[500 handlers]
  H --> DB[(SQLite)]
  Eval[eval and bench CLIs] --> Agent
```

Text version:

```text
Chat UI -> HTTP/SSE -> Agent (context, retrieval, plan, validate, confirm, execute, report)
Agent -> LLM adapter (mock by default)
Agent -> Registry -> handlers -> SQLite
eval and bench CLIs -> Agent
```

## Components

| Path | Responsibility | Doc |
| --- | --- | --- |
| `server/src/chat`, `server/src/http` | Transport, streamed turns, resume | [UI.md](UI.md) |
| `server/src/agent` | Turn pipeline, confirmation, idempotency, traces | [AGENT.md](AGENT.md) |
| `server/src/agent/improved` | Six optional optimizations | [AGENT.md](AGENT.md#improved-path) |
| `server/src/registry` | Module and action types, loader, validation, dispatcher, catalog check | this page |
| `server/src/catalog` | 50 modules with 10 actions each | [catalog README](../server/src/catalog/README.md) |
| `server/src/domain` | Business rules: dates, eligibility, assignment, policy | [AGENT.md](AGENT.md#follow-up-journeys-j2-j4-j5) |
| `server/src/storage` | `node:sqlite`, migrations, seed, repos | [README](../README.md#storage) |
| `server/src/llm` | Provider interface, mock and anthropic adapters | [LLM.md](LLM.md) |
| `server/src/eval`, `server/src/bench` | Evaluation and benchmark runners | [EVAL.md](EVAL.md), [BENCHMARKS.md](BENCHMARKS.md) |

## Turn lifecycle

1. Context: conversation-scoped state (selected ids, filters, pending question).
2. Retrieval: a ranked shortlist of at most `ASK_AI_RETRIEVAL_BUDGET` (12) actions.
3. Planning: the only model call. It returns a typed plan, a question, an answer or an unsupported reply.
4. Validation: unknown actions, cycles, bad references and schema errors are rejected before any effect.
5. Confirmation gate: destructive, external and bulk plans wait for approval.
6. Execution: steps run in dependency order, with retries, read-back verification and idempotency keys.
7. Report: plain code builds the text from step records. No model call.

Deterministic code owns dates (`server/src/domain/dates.ts`), eligibility and joins (`server/src/storage/queries.ts`, `server/src/domain/leadEligibility.ts`), rep assignment (`server/src/domain/assignment.ts`), permissions and state transitions. The model only chooses actions and arguments.

## Catalog and schemas

The catalog is data: 50 modules, 10 actions each, with the IDs of [TODO.md](../TODO.md). Each module is one file in `server/src/catalog`. Each action has a Zod input schema, a Zod output schema and `effects` (`read`, `write`, `destructive`, `external`). An action may add a `scope` hint for confirmation previews, a `verify` hint for read-back and `resolvers`.

Checks:

- `npm run catalog:check -- --strict` compares registered IDs with TODO.md and fails on a missing, duplicate or extra ID, a module without 10 actions, a permissive output schema or an empty input schema on a mutating action.
- `npm run test:smoke-actions` runs every handler on a seeded database and writes [the smoke report](evidence/smoke-actions/report.md).
- The loader fails startup with a list of problems on an invalid module.

## Registration example

A module is one file that default-exports `defineModule`. The agent needs no edit. This is the test-only extension `server/test/fixtures/extension/M99.ts`. The test `server/test/docs/registration-example.spec.ts` checks that this block equals the file and that the registry accepts it.

<!-- source: server/test/fixtures/extension/M99.ts -->
```ts
import { z } from 'zod'
import { ActionError, defineAction, defineModule } from '../../../src/registry/index.js'

export default defineModule({
  id: 'M99',
  name: 'Test extension',
  description: 'Test-only module. Not part of the shipped catalog.',
  actions: [
    defineAction({
      id: 'M99.A01',
      moduleId: 'M99',
      name: 'Echo',
      description: 'Return the given text.',
      input: z.object({ text: z.string().min(1) }),
      output: z.object({ text: z.string() }),
      effects: ['read'],
      execute: async ({ text }) => ({ text }),
    }),
    defineAction({
      id: 'M99.A02',
      moduleId: 'M99',
      name: 'Record note',
      description: 'Pretend to write a note.',
      input: z.object({ note: z.string() }),
      output: z.object({ saved: z.boolean() }),
      effects: ['write'],
      execute: async ({ note }) => {
        if (note === 'boom') throw new ActionError('note_rejected', 'Note rejected.')
        return { saved: true }
      },
    }),
    defineAction({
      id: 'M99.A03',
      moduleId: 'M99',
      name: 'Wipe notes',
      description: 'Pretend to delete all notes.',
      input: z.object({}),
      output: z.object({ deleted: z.number() }),
      effects: ['destructive'],
      execute: async () => ({ deleted: 0 }),
    }),
  ],
})
```

To add a real module: create `server/src/catalog/<file>.ts` like this, add its IDs to TODO.md and run `npm run catalog:check -- --strict`.

## Tool selection

Retrieval ranks actions with BM25 over names, descriptions and input field names. It never maps a phrase to an action. The planner sees a shortlist, and full schemas only for the top `ASK_AI_FULL_SCHEMA_K` (4) when selective schemas are on. When coverage looks weak, bounded widening adds candidates (at most `ASK_AI_WIDEN_ROUNDS`, hard maximum 2) without a model call. A request that matches nothing becomes a retrieval miss or an unsupported answer. Mock-provider effect of the optimizations: [improved-vs-baseline.md](evidence/improved-vs-baseline.md). Selection is scored in [the evaluation summary](evidence/eval/summary.md).

## Context

A context row per conversation holds selected ids, filters, timeframe, plan revision, ids seen in results and the pending question. History sent to the model is limited to `ASK_AI_HISTORY_LIMIT` (20) messages. Result sets are passed by id and count. A plan may refer to an earlier output with `{"$ref": "s1.items[].id"}`. Literal ids that the conversation never saw are rejected. Turns of one conversation run one at a time.

## Execution

- Validation before effects: [AGENT.md](AGENT.md#agent-core).
- Confirmation is bound to actor, conversation, plan revision, record ids and operation: [README](../README.md#confirmation-and-idempotency).
- Idempotency keys live in `agent_operations`.
- Failures are classified and retried within bounds: [RECOVERY.md](RECOVERY.md).
- With `concurrentReads` on, independent reads run in a pool of `ASK_AI_READ_CONCURRENCY` (4). Writes run alone, in plan order.

## Real versus mocked

| Component | Status |
| --- | --- |
| Agent pipeline, registry, validator, executor, confirmation, recovery | Real code |
| 500 action handlers and SQLite storage | Real code on a simulated CRM |
| Vue chat and HTTP API | Real |
| LLM | `mock` by default and in all tests and CI. `anthropic` is opt-in and not used by any committed result |
| Evaluation planner | Scripted mock planner. Plans still pass the real validator and executor |
| Email, SMS, payments, refunds | Local records only. Nothing is sent and no money moves |
| Latency and cost | Committed numbers are mock compute and character-based token estimates. Live values are `unmeasured` |

## Reproduce the evaluation

```bash
npm ci && npm run build
npm run eval:coverage
npm run eval -- --provider mock
npm run bench -- --provider mock
```

Details: [EVAL.md](EVAL.md), [BENCHMARKS.md](BENCHMARKS.md). Committed output: [eval summary](evidence/eval/summary.md), [bench report](evidence/bench/report.md). The full clean-checkout run is `npm run verify:clean` ([TESTING.md](TESTING.md)).

## Trade-offs

| Choice | Benefit | Cost |
| --- | --- | --- |
| One planning call per turn | Low latency and cost | The model cannot react to a read result inside the same call. Lookups use references and `needs_input` |
| Deterministic domain rules | Testable dates, joins and eligibility | Each new policy needs code |
| Lexical retrieval (BM25) | Offline, fast, explainable | Weak on paraphrase. Improved path adds context reranking and widening |
| Improved path behind flags | Baseline stays measurable | Can fail scenarios the baseline passes. See regressions in the [bench report](evidence/bench/report.md) |
| `node:sqlite` | No native dependency | Experimental in Node 22 |
| Mock-first testing | Offline, deterministic CI | Measures plumbing, not model quality |

## Limitations

- No authentication. Do not expose the app to untrusted networks.
- `node:sqlite` is experimental and prints a warning.
- All committed measurements use the mock provider. Live latency, cost and quality are `unmeasured`.
- `POST /api/chat` has no idempotency key: a retry creates a second user message.
- One process and one SQLite writer. Turn event buffers are kept in memory.
- A conversation read returns the last 200 messages.
- Cold benchmark runs only. 168 evaluation scenarios.
- No Docker setup is provided ([DEPLOYMENT.md](DEPLOYMENT.md)).

## Growth beyond 500 actions

Design notes. None of this is implemented.

- Shard the BM25 index by module and add a first-pass module ranker. The `ContextRetriever` interface already returns ranked candidates with a coverage signal.
- Add an embedding stage with the lexical ranker as fallback.
- Keep schemas lazy: stubs for most actions, full schema for the top few.
- Give each module an owner and its own spec. `catalog:check` and the quick CI suite already scope work by module.
- Watch CI cost: the smoke suite scales linearly with actions.
- Route by request: send simple single-action requests to a fast non-thinking model and multi-step ones to a thinking model. The live comparison in BENCHMARKS.md (Faster settings) shows the gap this would close: under 1 s at 60% task success against about 6 s at 79%.
