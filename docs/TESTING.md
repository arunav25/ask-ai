# Testing

All tests and CI use the mock provider. No test calls a real model, needs an API key or uses the network (except `npm ci` and `npm run audit:check`).

## Layers

| Layer | Command | What it proves |
| --- | --- | --- |
| Types and style | `npm run typecheck`, `npm run lint` | Server, web and tests compile. ESLint rules hold |
| Unit and integration | `npm test` | Server and web specs. Run `npm run build` first: the process test uses `server/dist` |
| Catalog | `npm run catalog:check -- --strict` | Registered IDs equal the 500 IDs of [TODO.md](../TODO.md) |
| Smoke of all actions | `npm run test:smoke-actions` | Every handler runs on seeded data. Report: [smoke report](evidence/smoke-actions/report.md) |
| Evaluation | `npm run eval:coverage`, `npm run eval -- --provider mock` | Scenarios replay through the real agent. See [EVAL.md](EVAL.md). Output: [eval summary](evidence/eval/summary.md) |
| Benchmark | `npm run bench -- --provider mock` | Baseline versus improved path, mock numbers only. See [BENCHMARKS.md](BENCHMARKS.md). Output: [bench report](evidence/bench/report.md) |
| Browser | `npm run test:e2e` | Chat flows in Chromium. See [UI.md](UI.md) |
| Docs | `npm run docs:check` | Links, anchors, `npm run` commands and the R12 index |
| Clean checkout | `npm run verify:clean` | The documented commands pass in a fresh clone. Transcript: [clean-checkout.md](evidence/clean-checkout.md) |

## Quick suite versus full suite

CI on pull requests runs `node scripts/ci/quick-test.mjs` (see [CLAUDE.md](../CLAUDE.md)). The full suite is `npm test` and `npm run test:smoke-actions`. Run both before a release.

## Docs check

`npm run docs:check` is offline and has no dependencies. It reads `README.md`, the root planning docs and `docs/**/*.md`, and fails with `file:line` on:

- a relative link to a missing file (the match is case sensitive),
- a `#anchor` that is not a heading of the target file (GitHub slug rules, duplicates get `-1`, `-2`),
- an `npm run <name>` that is not a `package.json` script (backlog notes are exempt),
- a missing or incomplete row in the README section `R12 topic index`,
- a host path or an API-key-like string,
- an env var in the README `Environment variables` table that is in neither `server/src/config.ts` nor `.env.example`, or a `config.ts` variable the README omits.

Links inside code fences and inline code are ignored. External `http(s)` links are not fetched. The tests are in `server/test/docs/`. A test builds a tree with a broken link and expects exit code 1.

## Clean checkout

`npm run verify:clean` runs `scripts/ci/clean-checkout.sh`. It clones the committed `HEAD` into a temp directory and runs, with a scrubbed environment (mock provider, temp data dir, random local port): `npm ci`, `typecheck`, `lint`, `docs:check`, `build`, `catalog:check -- --strict`, `seed`, a server boot with `/health` and one chat turn, `reset`, a state-hash comparison, `eval:coverage`, `eval`, `bench` and `npm test`. It ends by checking that tracked files did not change. It prints `PASS <step>` or `FAIL <step>` and exits 1 on the first failure. Uncommitted changes are not part of the clone. A failing step stops the script, stops the server it started and removes the temp directory (tested on a stub tree in `server/test/docs/clean-checkout.spec.ts`). `--list` prints the steps. `--keep` keeps the temp directory. Browser tests and `audit:check` are not part of it: CI runs them.

## Evidence files

Regenerate and commit these only on purpose:

- `npm run test:smoke-actions` writes `docs/evidence/smoke-actions/`.
- `npm run eval -- --provider mock --out docs/evidence/eval` writes `docs/evidence/eval/`.
- `npm run bench -- --provider mock --out docs/evidence/bench --publish` writes `docs/evidence/bench/` and `docs/benchmarks/latest.json`.
- `ASK_AI_WRITE_EVIDENCE=docs/evidence/improved-vs-baseline.md npx vitest run --project server improvedVsBaseline` writes the improved-versus-baseline table.

## Test-only variables

`ASK_AI_SMOKE_ONLY`, `ASK_AI_SMOKE_DEBUG` (smoke suite, see [README](../README.md#smoke-suite)), `BASE_URL` (e2e), `ASK_AI_MOCK_SCRIPT` (scripted mock model, refused in production), `ASK_AI_WRITE_EVIDENCE` (evidence output).

The acceptance audit of R01–R14 is in [AUDIT.md](AUDIT.md). `npm run docs:check` guards it: each of R01–R14 once, evidence paths exist, no Pending row in the TODO.md Evidence index (spec in `server/test/docs/check.spec.ts`).
