# Ask AI

Conversational assistant that completes work across a simulated CRM. Users describe a goal, refine it in chat and see what changed. Latency, cost and quality have equal weight.

- [PRD.md](PRD.md): product requirements (R01–R14) and acceptance journeys (J1–J7)
- [ENGINEERING.md](ENGINEERING.md): architecture, business rules and evaluation protocol
- [TODO.md](TODO.md): implementation phases and the 500-action catalog
- [CLAUDE.md](CLAUDE.md): agent instructions and the factory contract
- [docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md): persistent local app on http://127.0.0.1:3000 and PR previews on :3100
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): pipeline in PAT mode, local deploys and rollback
- [docs/SECURITY.md](docs/SECURITY.md): controls, fixed defects and the dependency audit exceptions
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): diagram, turn lifecycle, registration example, trade-offs, limitations, growth
- [docs/AGENT.md](docs/AGENT.md), [docs/LLM.md](docs/LLM.md), [docs/RECOVERY.md](docs/RECOVERY.md), [docs/UI.md](docs/UI.md): agent, model adapter, recovery and chat UI
- [docs/EVAL.md](docs/EVAL.md), [docs/BENCHMARKS.md](docs/BENCHMARKS.md): evaluation and benchmark runners
- [docs/AUDIT.md](docs/AUDIT.md): acceptance audit of R01–R14 with outstanding work, failed checks, unmeasured values and optional items
- [docs/TESTING.md](docs/TESTING.md), [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md): test layers and common failures

Most committed numbers come from the deterministic mock provider. Four live runs (68 of the 169 scenarios, both paths: Gemini 3.8 Flash at default and low thinking, Gemini 3.5 Flash-Lite, and Grok 4.20 non-reasoning) are in [docs/evidence/bench-live/](docs/evidence/bench-live/) and compared in [docs/BENCHMARKS.md](docs/BENCHMARKS.md#live-results-gemini-38-flash). The best result, Grok on the baseline path, reaches 83.8% task success and meets every latency target (direct p95 under 1.7 s); no run meets the 90% task-success target. The reports list every miss and failure.

## R12 topic index

Each topic names its document, one command and a file of evidence. `npm run docs:check` fails when a row, link or path is missing.

| Topic | Doc | Command | Evidence |
| --- | --- | --- | --- |
| Architecture and agent design | [ARCHITECTURE](docs/ARCHITECTURE.md#overview), [AGENT](docs/AGENT.md) | `npm run test:e2e` | [browser QA](docs/evidence/browser-qa.md) |
| Catalog | [ARCHITECTURE](docs/ARCHITECTURE.md#catalog-and-schemas) | `npm run catalog:check -- --strict` | [smoke report](docs/evidence/smoke-actions/report.md) |
| Schemas | [ARCHITECTURE](docs/ARCHITECTURE.md#catalog-and-schemas) | `npm run test:smoke-actions` | [smoke report](docs/evidence/smoke-actions/report.md) |
| Registration | [ARCHITECTURE](docs/ARCHITECTURE.md#registration-example) | `npm test` | [extension module](server/test/fixtures/extension/M99.ts) |
| Tool selection | [ARCHITECTURE](docs/ARCHITECTURE.md#tool-selection) | `npm run eval:coverage` | [improved vs baseline](docs/evidence/improved-vs-baseline.md) |
| Context | [ARCHITECTURE](docs/ARCHITECTURE.md#context) | `npm test` | [eval summary](docs/evidence/eval/summary.md) |
| Execution | [ARCHITECTURE](docs/ARCHITECTURE.md#execution) | `npm run eval -- --provider mock` | [eval summary](docs/evidence/eval/summary.md) |
| Real vs mocked | [ARCHITECTURE](docs/ARCHITECTURE.md#real-versus-mocked) | `npm run verify:clean` | [clean checkout](docs/evidence/clean-checkout.md) |
| Evaluation reproduction | [EVAL](docs/EVAL.md), [BENCHMARKS](docs/BENCHMARKS.md) | `npm run bench -- --provider mock` | [bench report](docs/evidence/bench/report.md) |
| Trade-offs | [ARCHITECTURE](docs/ARCHITECTURE.md#trade-offs) | `n/a` (discussion) | [bench report](docs/evidence/bench/report.md) |
| Limitations | [ARCHITECTURE](docs/ARCHITECTURE.md#limitations) | `n/a` (discussion) | [SECURITY](docs/SECURITY.md) |
| Growth beyond 500 actions | [ARCHITECTURE](docs/ARCHITECTURE.md#growth-beyond-500-actions) | `n/a` (design notes, not implemented) | [AGENT](docs/AGENT.md#improved-path) |

## Verify a clean checkout

`npm run verify:clean` clones the committed `HEAD` into a temp directory and runs these steps with the mock provider and a temp data dir. It prints `PASS` or `FAIL` per step. Browser tests and `audit:check` run in CI only. The live benchmark is never part of it. Step list: `bash scripts/ci/clean-checkout.sh --list`.

```bash
npm ci
npm run typecheck
npm run lint
npm run docs:check
npm run build
npm run catalog:check -- --strict
npm run seed
# start the server, check /health, send one chat turn, stop it
npm run reset
npm run eval:coverage
npm run eval -- --provider mock --out eval-out/clean-checkout
npm run bench -- --provider mock --out bench-out/clean-checkout
npm test
```

Transcript of a passing run: [docs/evidence/clean-checkout.md](docs/evidence/clean-checkout.md). Docker is not provided ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

## Setup

Requires Node 22 (see `.nvmrc`). No network, API key or model call is needed to build, test or run.

```bash
npm ci
npm run build
npm start            # http://localhost:3000, mock model, data in ./data
```

Development with hot reload (server on :3000, Vite on :5173 with an API proxy): `npm run dev`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Server (tsx watch) and Vite dev server |
| `npm run build` | Builds `web/dist` then `server/dist` |
| `npm start` | Runs the built server and serves the chat page at `/` |
| `npm run typecheck` | Type-checks server, server tests and web |
| `npm run lint` | ESLint (includes `vue/no-v-html`) |
| `npm test` | Vitest, server and web. Run `npm run build` first: the process test uses `server/dist` |
| `npm run test:smoke-actions` | Runs all 500 handlers on seeded databases (mock provider, no network) and writes `docs/evidence/smoke-actions/report.{json,md}`. Needs `npm run build`. Exits nonzero and names the ID on any failure |
| `npm run catalog:check -- --strict` | Fails on a missing, duplicate or extra ID, a module without exactly 10 actions, or a permissive schema |
| `npm run eval -- --provider mock` | Replays the 100+ evaluation scenarios against the real agent with a scripted mock planner. Labelled as a mock check. `npm run eval:coverage` checks modules by case types. See [docs/EVAL.md](docs/EVAL.md). Needs `npm run build` |
| `npm run bench -- --provider mock` | Replays the evaluation scenarios on the baseline and the improved path, writes a latency, spend and quality report with traces (`bench-out/`, or `--out docs/evidence/bench --publish` for the committed copy), and lists missed targets and failures. The page `/#/benchmarks` shows the mock run. For a live run see Live runs in docs/BENCHMARKS.md. See [docs/BENCHMARKS.md](docs/BENCHMARKS.md). Needs `npm run build` |
| `npm run docs:check` | Checks links, anchors, `npm run` commands and the R12 index in README.md and docs/. Exits 1 on any failure |
| `npm run verify:clean` | Runs the documented commands in a fresh clone of `HEAD` (see Verify a clean checkout) |
| `npm run test:e2e` | Playwright against `BASE_URL`, or a server it starts itself on a temp data dir |
| `npm run demo:reset` / `demo:start` / `demo:check` | Demo data reset, the demo server on port 3200 and the replay of the recording script. Mock provider only. See [docs/DEMO.md](docs/DEMO.md). Needs `npm run build` |
| `npm run audit:check` | Runs `npm audit` and fails on a high or critical advisory without a documented exception (needs network; runs in CI) |
| `npm run seed` | Writes the fixed demo conversation into `ASK_AI_DATA_DIR`. Safe to repeat |
| `npm run reset` | Deletes the database files in `ASK_AI_DATA_DIR`, then re-seeds. Stop the server first |
| `npm run local:*` | Persistent local runtime, see [docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md) |

First e2e run: `npx playwright install chromium`. The e2e run needs `npm run build` first. See docs/UI.md, section Tests, for the servers, the guard and the failure artifacts.

## Environment variables

Copy values from `.env.example`. The app reads the process environment only (it does not load `.env` itself).

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. Invalid values stop startup with a message naming `PORT` |
| `HOST` | `0.0.0.0` | Bind address |
| `ASK_AI_LLM_PROVIDER` | `mock` | `mock` (offline, deterministic), `anthropic` (official SDK; needs `ANTHROPIC_API_KEY`), `gemini` (needs `GEMINI_API_KEY` and `GEMINI_MODEL`) or `openai` (needs `OPENAI_API_KEY` and `OPENAI_MODEL`) |
| `ASK_AI_DATA_DIR` | `./data` | Directory for SQLite state. Must be writable. Not `/` or the home directory |
| `LOG_LEVEL` | `info` | pino level |
| `ASK_AI_LLM_TIMEOUT_MS` | `15000` | Model call timeout |
| `ASK_AI_MAX_MESSAGE_CHARS` | `4000` | Longest chat message |
| `ASK_AI_HISTORY_LIMIT` | `20` | Recent messages sent to the model |
| `ASK_AI_RETRIEVAL_BUDGET` | `12` | Candidate actions shown to the planner (1..40) |
| `ASK_AI_AGENT_MAX_STEPS` | `8` | Most steps in one plan (1..20) |
| `ASK_AI_CLOCK_ANCHOR` | unset (real time) | ISO time the server clock starts at, then runs on in real time. Set `2026-01-05T09:00:00Z` for a live demo on the seed data |
| `ASK_AI_IMPROVED` | off | Turns on all six improved-path switches (see docs/AGENT.md). Booleans take `true`, `false`, `1` or `0` |
| `ASK_AI_OPT_CONTEXT_RETRIEVAL`, `ASK_AI_OPT_SELECTIVE_SCHEMAS`, `ASK_AI_OPT_BOUNDED_WIDENING`, `ASK_AI_OPT_CONCURRENT_READS`, `ASK_AI_OPT_CACHE`, `ASK_AI_OPT_DATA_CACHE` | master value | One switch per optimization. `ASK_AI_OPT_CACHE` sets both caches unless `ASK_AI_OPT_DATA_CACHE` is given |
| `ASK_AI_READ_CONCURRENCY` | `4` | Most read steps in flight at once (1..8) |
| `ASK_AI_FULL_SCHEMA_K` | `4` | Actions that get a full schema when selective loading is on |
| `ASK_AI_WIDEN_ROUNDS` | `1` | Widening rounds before a request is reported as a miss (0..2) |
| `ASK_AI_CACHE_TTL_MS`, `ASK_AI_CACHE_MAX_ENTRIES` | `5000`, `500` | Read cache lifetime and size |
| `ASK_AI_BULK_THRESHOLD` | `5` | A plan that changes this many records or more needs approval (1..50) |
| `ASK_AI_CONFIRMATION_TTL_MS` | `900000` | How long an approval stays valid (60000..86400000) |
| `ASK_AI_MAX_CONFIRM_TARGETS` | `50` | A plan over this many records is refused (1..200) |
| `ASK_AI_SSE_HEARTBEAT_MS` | `15000` | Interval of the keep-alive comment on event streams (10..120000) |
| `ASK_AI_TURN_BUFFER_MAX` | `200` | Most events kept in memory for one live turn, for resume (10..2000) |
| `ASK_AI_TURN_TTL_MS` | `600000` | How long a finished turn's event buffer stays in memory (1000..86400000). Replay then comes from storage |
| `ASK_AI_MAX_STREAMS_PER_ACTOR` | `4` | Open event streams per actor. More gets 429 `too_many_streams` (1..50) |
| `ASK_AI_MOCK_SCRIPT` | none | Path to a JSON fixture list for the mock provider. Tests and e2e only. Refused when `NODE_ENV=production` |
| `ASK_AI_BENCH_LIVE_AUTHORIZED` | none | Gate for a live benchmark. Only the user sets it (see Live runs in docs/BENCHMARKS.md) |
| `ASK_AI_DEMO_DIR` | `./data/demo` | Data dir of `npm run demo:reset` and `demo:start`. Only `./data/demo` or a temp `askai-demo-*` dir is accepted |
| `ASK_AI_DEMO_PORT` | `3200` | Port of `npm run demo:start` |
| `ANTHROPIC_API_KEY` | none | Required only when the provider is `anthropic` |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Model name sent to Anthropic |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | none | Both required only when the provider is `gemini`. Startup fails with `not_configured` if either is missing |
| `OPENAI_BASE_URL` | unset (`https://api.openai.com/v1`) | An OpenAI-compatible endpoint for the `openai` provider, for example `https://api.x.ai/v1` for Grok. HTTPS only |
| `GEMINI_THINKING_LEVEL` | unset (model default) | `minimal`, `low`, `medium` or `high`. Lower is faster and cheaper; see the live comparison in docs/BENCHMARKS.md. A model that does not accept the level returns a 400 |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | none | Both required only when the provider is `openai`. Startup fails with `not_configured` if either is missing |
| `ASK_AI_LLM_MAX_RETRIES` | `2` | Retries of transient errors per request (0..5) |
| `ASK_AI_ACTION_TIMEOUT_MS` | `5000` | Wait limit per handler attempt (50..60000) |
| `ASK_AI_ACTION_MAX_ATTEMPTS` | `3` | Attempts per step, first included (1..5). Only transient failures repeat |
| `ASK_AI_RETRY_BACKOFF_MS` | `200` | Base delay between attempts. Doubles each time (0..5000) |
| `ASK_AI_RETRY_BACKOFF_CAP_MS` | `2000` | Largest delay (0..30000) |
| `ASK_AI_RUN_MAX_RETRIES` | `20` | Extra attempts one run may use in total (0..200) |
| `ASK_AI_LLM_BACKOFF_MS` / `ASK_AI_LLM_BACKOFF_CAP_MS` | `250` / `2000` | Exponential backoff base and cap with full jitter |
| `ASK_AI_LLM_MAX_REPAIRS` | `1` | Repair attempts for invalid output per request (0..3) |
| `ASK_AI_LLM_MAX_TOKENS` | `1024` | `max_tokens` for chat answers |
| `ASK_AI_LLM_TOTAL_TIMEOUT_MS` | `20000` | Hard time cap for all attempts of one request. Must be at least `ASK_AI_LLM_TIMEOUT_MS` |
| `ASK_AI_PRICE_INPUT_PER_MTOK`, `ASK_AI_PRICE_OUTPUT_PER_MTOK`, `ASK_AI_PRICE_CACHE_READ_PER_MTOK`, `ASK_AI_PRICE_CACHE_WRITE_PER_MTOK` | `3`, `15`, `0.3`, `3.75` | USD per million tokens, used for cost estimates. The defaults are Anthropic's. With `gemini` or `openai`, copy rates from the provider's pricing page and set the source and date, or the cost stays 0. The mock costs 0 |
| `ASK_AI_PRICE_SOURCE`, `ASK_AI_PRICE_AS_OF` | Anthropic pricing URL, `2026-12-20` | Where the rates came from and the date the rates were recorded (`YYYY-MM-DD`) |

See [docs/LLM.md](docs/LLM.md) for the adapter, retries, repair, cost and the usage ledger.

## API

- `GET /health` returns `{"status":"ok","version":"<version>"}`.
- `POST /api/chat` with `{"message": "...", "conversationId"?: "..."}` returns the user message, the assistant message and usage counters. Errors use `{"error":{"code","message","details"?}}`: 400 validation, 404 unknown conversation, 413 too large, 504 model timeout, 502 model error. After a model failure the user message is still stored. A retry posts the text again and creates a second user message (no idempotency key yet).
- `GET /api/conversations` lists the actor's conversations, newest first: `{items:[{id,title,updatedAt,messageCount,status}], next?}`. Query `limit` (1..50) and `cursor`.
- `GET /api/conversations/:id` returns the stored messages (the last 200). Assistant messages carry their public `run` (the last 40; older ones have `runOmitted`). Another actor's conversation returns 404.
- `POST /api/chat/stream`, `GET /api/turns/:turnId`, `GET /api/turns/:turnId/events?after=N`: streamed turns with a client turn id. See [docs/UI.md](docs/UI.md).
- Any other route returns a JSON 404.

There is no authentication yet. Conversations are isolated only by unguessable IDs. Do not expose this build to untrusted networks.

## Storage

SQLite through the built-in `node:sqlite` module (Node 22), in `ASK_AI_DATA_DIR/askai.db` (WAL mode). It is experimental in Node 22 and prints a warning. The app hides only that warning. All use sits in `server/src/storage/db.ts`, so a switch to better-sqlite3 changes one file. Migrations in `server/src/storage/migrations` are numbered and forward-only; a database from a newer build is refused. `reset` deletes only `askai.db`, `askai.db-wal` and `askai.db-shm`.

## Data model and fixtures

Migrations 002 to 005 add the shared CRM tables: workspace_settings (timezone, Monday week start), users, teams, team_members, companies, contacts, campaigns, leads, message_templates, invoices, crm_conversations, crm_messages, emails, appointments, availability and tasks. Chat keeps its own `conversations` and `messages` tables. Every domain table has a stable text `id`, `workspace_id`, an integer `version`, and ISO UTC `created_at` and `updated_at`. Foreign keys are enforced. Emails with status `sent` are simulated local records; nothing is sent.

Code layout: `server/src/domain` (types, typed errors, `policy.ts` with the week, overdue and rep rules), `server/src/storage/repos` (generic get, list, find, insert and `update(id, expectedVersion, patch)`; a stale version throws `VersionConflictError`), `server/src/storage/queries.ts` (shared rule queries) and `server/src/storage/fixtures` (the seed).

The seed uses a frozen clock, `2026-01-05T09:00:00Z` (Monday 04:00 in `America/New_York`), and hand-written fixtures with fixed IDs. The evaluation clock must equal it. The logical state hash (SHA-256 of a canonical dump of all tables) is asserted in `server/test/seed-domain.spec.ts`. After a deliberate fixture change, run `npx vitest run --project server seed-domain` and copy the printed hash.

Dev and eval state: use one `ASK_AI_DATA_DIR` for each, for example `ASK_AI_DATA_DIR=./data/eval npm run reset`. Directories share nothing. `reset` only touches its own directory.

Fixtures per journey:

| Journey | Fixture IDs and boundaries |
| --- | --- |
| J3 | `lead-j3-unbooked-*`, `lead-j3-booked-*` (active booking), `lead-j3-cancelled-only-*` (counts as unbooked), `lead-j3-completed-1` (not an active booking) |
| J4 | Last week is [2025-12-29T05:00Z, 2026-01-05T05:00Z). `lead-j4-edge-start` is in. `lead-j4-edge-end`, `lead-j4-before`, `lead-j4-after` are out. Replies: `replied-*`, `outbound-only-*`, `inbound-before-1` (not a reply), `never-*`. Reps: Ana and Ben tie at 1 open task, Cleo is overloaded (5), Dev is inactive, Eli has time off, team-support has no eligible rep |
| J5 | Campaign `FB-2026-SPRING` leads, `lead-j5-fb-old`, prior-run tasks `task-prior-1..3` due 2026-01-06 |
| J6 | `inv-j6-d14`, `d15` (excluded), `d16` (included), paid, void and draft invoices (excluded). `inv-j6-d16-reminded-week` and `inv-j6-d19-same-customer` share a customer reminded this week. Drafts do not count as reminders. Template `tpl-invoice-reminder` |
| J7 | `contact-sarah-chen` (Acme, Ana) and `contact-sarah-okafor` (Northwind, Ben) |

## Mock provider

`ASK_AI_LLM_PROVIDER=mock` replies `Mock reply #<n>: you said "<message>"`, where `<n>` counts user messages. Token counts are a heuristic (characters / 4). Messages containing `[[mock:timeout]]`, `[[mock:error]]` or `[[mock:invalid]]` force a failure, for tests of the error path.

## Action registry

Modules live in `server/src/catalog/`. Each file default-exports `defineModule({ id, name, description, actions })`. The server loads them at startup and fails with a list of problems if one is invalid (duplicate ID, prefix mismatch, bad schema, missing handler, bad effects). Test-only modules go in `server/test/fixtures/`.

`npm run build && npm run catalog:check` compares registered IDs with `TODO.md`. Partial mode (default) fails on duplicate or extra IDs and reports implemented/expected per module. `--strict` also fails on missing IDs, a module with other than 10 actions, a permissive output schema and an empty input schema on a mutating action. Other flags: `--json`, `--dir`, `--todo`.

### Smoke suite

`npm run test:smoke-actions` is a separate Vitest project (`smoke`). `npm test` does not run it. For each ID it finds two valid inputs from the input schema and the seeded database (`server/test/smoke/generate.ts`), runs the handler through the real dispatcher with the confirmation gate on, and checks the output schema, the state change and a placeholder verdict. A handler is a placeholder when its output is empty, a mutating action changes nothing, or two different valid inputs give the same output. When no second record is in the right state, the action must reject unknown ids instead. IDs the generator cannot satisfy have a reviewed fixture in `server/test/smoke/overrides.ts`; the list of allowed constant outputs is capped at 15 and shown in the report. The report holds no timestamps or durations, so a second run changes nothing. `ASK_AI_SMOKE_ONLY=M13` runs one module or ID and skips the report. `ASK_AI_SMOKE_REPORT_DIR` is set by the project config. `ASK_AI_SMOKE_DEBUG=1` prints why an ID found no input.

## Agent

A chat turn runs through context, retrieval, one planning call, validation, execution and a report. See [docs/AGENT.md](docs/AGENT.md).

## Confirmation and idempotency

Destructive actions, external actions and plans that change `ASK_AI_BULK_THRESHOLD` records or more do not run on their own. The chat shows a card with the operation, the record count and example records. Nothing changes until you press Approve. Decline changes nothing.

- Confirm-required steps come from each action's `effects`. Repeated single-record steps in one plan count as one batch. The thresholds live in `POLICY` (`server/src/domain/policy.ts`).
- Approval is bound to the actor, the conversation, the plan revision, the record ids and the operation. A later plan, another conversation or another actor makes it invalid (`stale_confirmation`, `confirmation_forbidden`).
- On approve, only the previewed ids can change. Records added since the preview are not touched. Records that changed or vanished are skipped and reported. If most of them changed, nothing runs and a new preview is returned (`scope_changed`).
- Each confirmed write has an idempotency key stored in `agent_operations` (unique per conversation). Retrying an approval replays the stored result. A new request gets a new confirmation and new keys.
- API: `POST /api/confirmations/:id/approve`, `POST /api/confirmations/:id/decline` (body `{conversationId, token}`) and `GET /api/conversations/:id/confirmation`. The last one restores a pending card after a reload. It issues a new token and the old one stops working.
- Actions can add an optional `scope` hint (`server/src/registry/types.ts`) for example records and for the recheck. Without a hint, record ids come from the primary id arguments and the recheck relies on the action's own errors.
