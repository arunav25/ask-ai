# Ask AI

Conversational assistant that completes work across a simulated CRM. Users describe a goal, refine it in chat and see what changed. Latency, cost and quality have equal weight.

- [PRD.md](PRD.md): product requirements (R01–R14) and acceptance journeys (J1–J7)
- [ENGINEERING.md](ENGINEERING.md): architecture, business rules and evaluation protocol
- [TODO.md](TODO.md): implementation phases and the 500-action catalog
- [CLAUDE.md](CLAUDE.md): agent instructions and the factory contract
- [docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md): persistent local app on http://127.0.0.1:3000 and PR previews on :3100
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): pipeline in PAT mode, local deploys and rollback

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
| `npm run test:e2e` | Playwright against `BASE_URL`, or a server it starts itself on a temp data dir |
| `npm run seed` | Writes the fixed demo conversation into `ASK_AI_DATA_DIR`. Safe to repeat |
| `npm run reset` | Deletes the database files in `ASK_AI_DATA_DIR`, then re-seeds. Stop the server first |
| `npm run local:*` | Persistent local runtime, see [docs/LOCAL_SETUP.md](docs/LOCAL_SETUP.md) |

First e2e run: `npx playwright install chromium`. The e2e run needs `npm run build` first.

## Environment variables

Copy values from `.env.example`. The app reads the process environment only (it does not load `.env` itself).

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. Invalid values stop startup with a message naming `PORT` |
| `HOST` | `0.0.0.0` | Bind address |
| `ASK_AI_LLM_PROVIDER` | `mock` | `mock` (offline, deterministic) or `anthropic` (real calls through the official SDK; needs `ANTHROPIC_API_KEY`) |
| `ASK_AI_DATA_DIR` | `./data` | Directory for SQLite state. Must be writable. Not `/` or the home directory |
| `LOG_LEVEL` | `info` | pino level |
| `ASK_AI_LLM_TIMEOUT_MS` | `15000` | Model call timeout |
| `ASK_AI_MAX_MESSAGE_CHARS` | `4000` | Longest chat message |
| `ASK_AI_HISTORY_LIMIT` | `20` | Recent messages sent to the model |
| `ANTHROPIC_API_KEY` | none | Required only when the provider is `anthropic` |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Model name sent to Anthropic |
| `ASK_AI_LLM_MAX_RETRIES` | `2` | Retries of transient errors per request (0..5) |
| `ASK_AI_LLM_BACKOFF_MS` / `ASK_AI_LLM_BACKOFF_CAP_MS` | `250` / `2000` | Exponential backoff base and cap with full jitter |
| `ASK_AI_LLM_MAX_REPAIRS` | `1` | Repair attempts for invalid output per request (0..3) |
| `ASK_AI_LLM_MAX_TOKENS` | `1024` | `max_tokens` for chat answers |
| `ASK_AI_LLM_TOTAL_TIMEOUT_MS` | `20000` | Hard time cap for all attempts of one request. Must be at least `ASK_AI_LLM_TIMEOUT_MS` |
| `ASK_AI_PRICE_INPUT_PER_MTOK`, `_OUTPUT_`, `_CACHE_READ_`, `_CACHE_WRITE_` (`..._PER_MTOK`) | `3`, `15`, `0.3`, `3.75` | USD per million tokens, used for cost estimates with the anthropic provider. The mock costs 0 |
| `ASK_AI_PRICE_SOURCE`, `ASK_AI_PRICE_AS_OF` | Anthropic pricing URL, `2026-12-20` | Where the rates came from and the date the rates were recorded (`YYYY-MM-DD`) |

See [docs/LLM.md](docs/LLM.md) for the adapter, retries, repair, cost and the usage ledger.

## API

- `GET /health` returns `{"status":"ok","version":"<version>"}`.
- `POST /api/chat` with `{"message": "...", "conversationId"?: "..."}` returns the user message, the assistant message and usage counters. Errors use `{"error":{"code","message","details"?}}`: 400 validation, 404 unknown conversation, 413 too large, 504 model timeout, 502 model error. After a model failure the user message is still stored. A retry posts the text again and creates a second user message (no idempotency key yet).
- `GET /api/conversations/:id` returns the stored messages (the last 200).
- Any other route returns a JSON 404.

There is no authentication yet. Conversations are isolated only by unguessable IDs. Do not expose this build to untrusted networks.

## Storage

SQLite through the built-in `node:sqlite` module (Node 22), in `ASK_AI_DATA_DIR/askai.db` (WAL mode). It is experimental in Node 22 and prints a warning. The app hides only that warning. All use sits in `server/src/storage/db.ts`, so a switch to better-sqlite3 changes one file. Migrations in `server/src/storage/migrations` are numbered and forward-only; a database from a newer build is refused. `reset` deletes only `askai.db`, `askai.db-wal` and `askai.db-shm`.

## Mock provider

`ASK_AI_LLM_PROVIDER=mock` replies `Mock reply #<n>: you said "<message>"`, where `<n>` counts user messages. Token counts are a heuristic (characters / 4). Messages containing `[[mock:timeout]]`, `[[mock:error]]` or `[[mock:invalid]]` force a failure, for tests of the error path.
