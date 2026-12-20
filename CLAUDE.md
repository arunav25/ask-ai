# Ask AI | Agent instructions

Read [PRD.md](PRD.md), [ENGINEERING.md](ENGINEERING.md) and [TODO.md](TODO.md) before editing. PRD.md is the product contract, ENGINEERING.md the engineering defaults, TODO.md the phases and the action catalog. Use the catalog as data, never as a prompt-to-action lookup table.

## Delivery

Work arrives through the SuperPlane factory in `.superplane/` (Plan → Plan review → Design → Implement → Test gate → Review → Verify → Approve → Release & observe). One task, one pull request against `master`. Follow the task's `plan` and `design` artifacts.

## Factory contract

The pipeline's test gate, PR smoke run and release step depend on these. Keep them working in every PR. The first scaffold task creates them.

| Contract | Requirement |
| --- | --- |
| Install | `npm ci` from the repository root installs everything (use npm workspaces if the frontend is a separate package). Commit `package-lock.json`. |
| Scripts | Root `package.json` has `typecheck`, `test`, `build` and `start`, plus `dev`, `lint`, `seed` and `reset` once they exist. |
| Boot | After `npm run build`, `npm start` serves the backend and the built Vue chat on `PORT` (default 3000) and `HOST` (default 0.0.0.0). |
| Health | `GET /health` returns 200 with `{"status":"ok","version":"<version>"}`, needs no auth and no model call. |
| LLM | `ASK_AI_LLM_PROVIDER=mock` selects a deterministic offline provider. It needs no API key, makes no network calls, and lets the app boot and answer a basic chat turn. |
| Data | `ASK_AI_DATA_DIR` sets where persistent state lives (default `./data`, gitignored). `npm run seed` and `npm run reset` work on it and are deterministic. |
| Logs | Structured JSON logs (pino levels: 50 = error, 60 = fatal). No secrets or sensitive fields in logs or traces. |
| CI | `.github/workflows/ci.yml` runs `npm ci`, `typecheck`, `lint`, `build`, `catalog:check` and then the quick suite (`npm run test:quick` and `npm run test:smoke-actions:quick`: every spec except the per-module catalog specs of modules the change does not touch, and the smoke suite's A01 of every module) on pull requests to `master`. The Approve gate requires it to be green. The full suite (`npm test`, `npm run test:smoke-actions`) runs locally in the factory's Test gate and in CI only on demand (Run workflow with full); run it before release. |
| Node | Node version pinned in `.nvmrc` (22.x). |
| Local runtime | Root `package.json` exposes `local:setup`, `local:start`, `local:stop`, `local:restart`, `local:status`, `local:logs`, `local:deploy`, `local:preview` and `local:verify`, each calling `bash scripts/local/askai-local.sh <command>` (see docs/LOCAL_SETUP.md). Browser tests are `npm run test:e2e` and honour `BASE_URL`. |

## Rules

- Database migrations: one file per migration in `server/src/storage/migrations`, named `<UTC YYYYMMDDHHMM>_<task>_<slug>.ts` and default-exporting `{ up(db) }`. They load automatically in file-name order and are tracked by name, so never number them or add them to a list. Files 001–021 predate this rule. In tests, use `migrationsBefore(prefix)` and `migrationIdsFrom(prefix)` from `server/test/helpers.ts` instead of hard-coding later migrations.
- Tests and CI use the mock provider: no real model calls, no API keys, no network. Live model runs belong only to benchmarks and are labelled as such.
- Never commit secrets or `.env` files. Add every variable to `.env.example` with a placeholder and document it in the README.
- Simulated platform only: never contact real recipients, send real messages or move money.
- Tick a TODO.md item only when it is implemented and tested in the same PR, and record the test command or evidence path.
- Do not add Claude co-author or attribution lines to commits or pull requests.
- Background servers: capture the PID (`npm start & pid=$!`) and stop it with `kill "$pid"`. Never kill processes by name or pattern.
