# Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `npm ci` or startup fails on an old Node | `package.json` requires Node `>=22.13` | Use the version in `.nvmrc` (22) |
| `ExperimentalWarning` about SQLite | `node:sqlite` is experimental in Node 22 | The app hides only this warning. See [README](../README.md#storage) |
| `npm test`, `eval` or `bench` fail with a missing `server/dist` | The build did not run | `npm run build` first |
| Startup exits with a message naming `PORT` | `PORT` is not a valid port | Unset it or give a number |
| `EADDRINUSE` | Another process uses the port | Set `PORT`, or stop the other server with `npm run local:stop` |
| `ASK_AI_DATA_DIR must not be empty`, `... must not be a filesystem root`, `... must not be the home directory`, `... is not writable` | Bad data directory | Point `ASK_AI_DATA_DIR` to a writable project directory |
| `reset` fails or the data looks stale | The server is running | Stop the server, then `npm run reset` |
| `seed-domain` spec reports a different state hash | A fixture changed | If deliberate, run `npx vitest run --project server seed-domain` and copy the printed hash (see [README](../README.md#data-model-and-fixtures)) |
| `ASK_AI_LLM_PROVIDER=anthropic` exits with `ANTHROPIC_API_KEY: required when ASK_AI_LLM_PROVIDER=anthropic` | No key | Use `mock`, or set the key in the process environment |
| `ASK_AI_LLM_TOTAL_TIMEOUT_MS: must be >= ASK_AI_LLM_TIMEOUT_MS` | Inconsistent timeouts | Raise the total or lower the call timeout |
| `ASK_AI_MOCK_SCRIPT is not allowed in production` | `NODE_ENV=production` with a mock script | Unset one of them. See [DEPLOYMENT.md](DEPLOYMENT.md) |
| `catalog:check` prints `<id> is not a module in TODO.md`, `<id> has N actions (expected 10)`, `<id> has no module` or `<id> output schema is permissive` | Catalog and TODO.md differ, or a schema is too loose | Fix the module file or TODO.md. See [the catalog README](../server/src/catalog/README.md) |
| Chat returns 413, 429 `too_many_streams`, 502 or 504 | Message too long, too many open streams, model error, model timeout | See the API section of the [README](../README.md#api) and [LLM.md](LLM.md) |
| Playwright cannot find a browser | Chromium not installed | `npx playwright install chromium`. See [UI.md](UI.md) |
| `audit:check` fails offline | It calls `npm audit` | Run it with network access |
| CI: smoke or evaluation evidence differs | Committed evidence is stale | Regenerate it as listed in [TESTING.md](TESTING.md#evidence-files) |
| `docs:check` prints `file:line: [rule] message` | A broken link, anchor, command or R12 row | Fix the line named. See [TESTING.md](TESTING.md#docs-check) |
| `verify:clean` prints `FAIL <step>` | That step failed in the clone | Run the same command in your tree. Commit first: the clone uses `HEAD` |
