## Objective
Create the Ask AI foundation: a TypeScript Node.js backend, a Vue.js chat frontend, configuration validation, persistent storage, a mock LLM provider behind an adapter, and the full factory contract in CLAUDE.md, so every later task builds on a running, tested app.

## Requirements
PRD R01 (foundation only: one conversational turn through UI, backend and mock model), R03 (storage, seed/reset foundation), R11 (install/run commands). TODO.md Phase 1 items 2, 3 and 5. CLAUDE.md "Factory contract" (all rows, including Local runtime).

## Modules and actions
None yet. Do not implement catalog actions in this task.

## Dependencies
None. Base branch `master`.

## Scope
In:
- npm workspaces (for example `server/` and `web/`), one root `package-lock.json`, `.nvmrc` = 22.
- Backend: Fastify (or similar) + zod config validation; `GET /health` → `{"status":"ok","version":"<package version>"}`; serves the built Vue app at `/`; JSON logs (pino); graceful shutdown.
- `POST /api/chat` (or equivalent) accepting a message and conversation ID, returning the assistant reply from the provider adapter. Persist conversations and messages.
- LLM adapter interface (structured output, usage counters, timeout, errors) with a deterministic `mock` provider selected by `ASK_AI_LLM_PROVIDER=mock` (default in dev/test). A real provider (Anthropic) may be stubbed behind the same interface but must not be required.
- Storage under `ASK_AI_DATA_DIR` (default `./data`): SQLite (`node:sqlite` or better-sqlite3) with migrations; `npm run seed` and `npm run reset` (deterministic, seed with a fixed seed and clock); state survives restart.
- Vue 3 + Vite chat page: message list, input, send, loading state, error state; keyboard-accessible.
- Root scripts: `dev`, `build`, `start`, `typecheck`, `lint`, `test`, `test:e2e` (Playwright against `BASE_URL`, default a server it starts itself), `seed`, `reset`, and `local:setup|start|stop|restart|status|logs|deploy|preview|verify` → `bash scripts/local/askai-local.sh <cmd>`.
- `.github/workflows/ci.yml`: `npm ci`, `typecheck`, `lint`, `build`, `test` on pull requests and pushes to `master` (Node from `.nvmrc`).
- `.env.example` with every variable and placeholders; README setup section with real commands and variables.
Out: catalog modules, retrieval, planning, confirmations (later tasks).

## Acceptance criteria
- [ ] Clean checkout: `npm ci && npm run typecheck && npm run lint && npm run build && npm test` passes with no network and no API key.
- [ ] `PORT=3000 HOST=127.0.0.1 ASK_AI_LLM_PROVIDER=mock ASK_AI_DATA_DIR=/tmp/x npm start` serves `/health` (exact JSON shape) and the chat page at `/`.
- [ ] A chat message sent from the UI returns a mock reply, and the conversation is still there after a server restart.
- [ ] `npm run seed` twice produces identical data; `npm run reset` returns to the seeded state; neither touches anything outside `ASK_AI_DATA_DIR`.
- [ ] Invalid config (for example `PORT=abc`) fails startup with a clear message.
- [ ] `npm run test:e2e` loads the page, sends a message, sees the reply, and reports no console errors.
- [ ] CI workflow runs and is green on the PR.
- [ ] TODO.md Phase 1 items ticked only where done, with the test command.

## Test cases
Config parsing (valid, invalid, defaults); health route; chat route happy path with mock provider; persistence across app restart (in-process); seed determinism; reset; mock provider determinism; e2e chat turn.

## Failure cases
Missing/invalid env → startup error; provider timeout/error → chat returns a structured error and the UI shows it; unknown route → 404 JSON; data dir not writable → clear startup error.

## Verification commands
```
npm ci && npm run typecheck && npm run lint && npm run build && npm test
PORT=3998 HOST=127.0.0.1 ASK_AI_LLM_PROVIDER=mock ASK_AI_DATA_DIR=$(mktemp -d) npm start & pid=$!
curl -fsS http://127.0.0.1:3998/health && curl -fsS http://127.0.0.1:3998/ | grep -i '<div id="app"'
kill "$pid"
npm run test:e2e
```

## Definition of done
All acceptance criteria pass in CI and in the Review stage smoke run; one PR against `master`; README and `.env.example` updated; no secrets; no real model calls.
