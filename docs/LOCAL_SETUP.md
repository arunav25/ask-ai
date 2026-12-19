# Local setup and host-side runtime

Two ways to run Ask AI on your Mac:

1. **Development** from your checkout: `npm ci`, `npm run dev`. Uses `./data` (gitignored).
2. **Persistent local runtime** (`scripts/local/askai-local.sh`): keeps the latest verified `master` on http://127.0.0.1:3000 and a PR preview on http://127.0.0.1:3100, independent of SuperPlane runners, terminals and Claude sessions.

SuperPlane runners build and smoke-test inside containers whose ports are not reachable from the host. The local runtime is what you open in the browser.

## Commands

| npm script | Direct command | What it does |
| --- | --- | --- |
| `npm run local:setup` | `scripts/local/askai-local.sh setup` | Creates `~/.ask-ai-local`, a bare mirror of the GitHub repo, `config.env` and `app.env`. |
| `npm run local:deploy` | `… deploy [sha]` | Builds and tests `origin/master` (or a master commit) in an isolated worktree, boots it against a copy of master data, then switches :3000 to it. Rolls back on failure. |
| `npm run local:preview -- <pr>` | `… preview <pr>` | Builds, tests and serves a trusted same-repository PR head on :3100, then runs `npm run test:e2e` against it when that script exists. |
| `npm run local:start` | `… start` | Starts the master app, the last preview and the deploy watcher. Deploys first if nothing is deployed. |
| `npm run local:stop` | `… stop` | Stops master, preview and watcher. Data is kept. |
| `npm run local:restart` | `… restart` | Stop, refresh the installed script, start. |
| `npm run local:status` | `… status` | Health, deployed commit and time, preview PR and commit, watcher state, last attempt. |
| `npm run local:logs [-- master\|preview\|watcher\|candidate]` | `… logs …` | Follows a log in `~/.ask-ai-local/logs`. |
| `npm run local:verify [-- port]` | `… verify [port]` | Checks `/health` and that `/` serves the chat page. |
| | `… watch on\|off` | Enables or disables the deploy watcher. |
| | `… autostart on\|off` | Opt-in: start master, preview and watcher at login. |

## Endpoints

| Service | URL |
| --- | --- |
| SuperPlane | http://localhost:8000 |
| Ask AI master | http://127.0.0.1:3000 (health: `/health`, benchmarks: `/benchmarks` once built) |
| Ask AI PR preview | http://127.0.0.1:3100 |
| Candidate check (internal, short-lived) | 127.0.0.1:3090 |

Everything binds to loopback. Ports are checked before start; the tool never stops a process it did not start.

## Data directories

| Purpose | Location |
| --- | --- |
| Development (`npm run dev`) | `./data` in your checkout |
| Deployed master | `~/.ask-ai-local/data/master` (never reset by the tool; backed up before each switch to `backups/`) |
| PR previews | `~/.ask-ai-local/data/preview/pr-<n>` (seeded on first start) |
| Candidate check | `~/.ask-ai-local/data/candidate` (a fresh copy of master data per deploy) |
| Tests during deploy/preview | `~/.ask-ai-local/data/candidate-test`, `data/preview-test` |
| Evaluation runs | `~/.ask-ai-local/data/eval` |

## Configuration

- `~/.ask-ai-local/config.env`: ports, branch, watcher interval, Node binary. Edit and run `npm run local:restart`.
- `~/.ask-ai-local/app.env` (mode 600): extra env for the local apps. Defaults to `ASK_AI_LLM_PROVIDER=mock`. A real provider key goes here only, never in the repository, and live model calls cost money.
- Node: the tool warns when the host Node major differs from `.nvmrc`. Point `NODE_BIN`/`NPM_BIN` at a matching Node to silence it.
