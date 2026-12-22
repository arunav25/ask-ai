# Demo script (2–5 minutes, target 4:00)

This guide is the path for the recorded demo. `npm run demo:record` records the demo with no person at the keyboard (see Recording). The same steps run unattended as `npm run demo:check`, which fails when a screen differs from this guide.

The prompts, expected screens and counts live in `e2e/demo/script.ts`. This file repeats them for the presenter. `server/test/demo/doc.spec.ts` fails when the two differ.

## Prerequisites

- Node 22 (see `.nvmrc`), then `npm ci` and `npm run build`.
- Mock provider only. The demo server is the scripted e2e server: it is loopback only, has test hooks and must never hold production data.
- Do not call a real model for this recording path.

## Commands

| Command | Effect |
| --- | --- |
| `npm run demo:reset` | Deletes the database files in the demo data dir, then migrates and seeds. Wraps `npm run reset`. Refuses a dir that a running `demo:start` server uses (pid file); stop the server first. |
| `npm run demo:start` | Seeds the demo data dir when it is empty, then serves the app on http://127.0.0.1:3200. |
| `npm run demo:record` | Resets the demo data dir, starts the demo server, drives the six segments in Chromium at 1280×800 with captions and video on, then stops the server it started (by PID). Writes `demo-out/`. |
| `npm run demo:check` | Replays every step below twice on a fresh seed, then checks that three altered scripts fail. |

Fresh start for a recording:

```
npm run demo:reset
npm run demo:start
```

`demo:reset` and `demo:start` use `ASK_AI_DEMO_DIR` (default `./data/demo`) and `ASK_AI_DEMO_PORT` (default 3200). The reset only accepts `./data/demo` or a temp dir named `askai-demo-*`. Reset is deterministic: the same seed gives the same data every time.

Run the segments in order on one fresh seed. Segment 4 approves tasks for the leads that segment 3 only previews. After a take, run `npm run demo:reset` and restart.

## Recording

```
npm ci && npm run build
npm run demo:record
```

The command runs the steps of `e2e/demo/script.ts` through `e2e/demo/runner.ts`. It adds pacing and a caption bar and does not copy the steps. The caption bar is injected by the recorder (`e2e/record/`), so it is not in the app or its bundle. If a step diverges, the run exits non-zero and names it as `DEMO STEP <id>`. It needs Chromium (`npx playwright install chromium`), a free port (`ASK_AI_DEMO_PORT`, default 3200) and no running `demo:start` server. It never reads an API key and only talks to loopback.

Pacing: prompts are typed at 45 ms per character. Each result stays on screen until its segment reaches the end time in the Timing table, so the total is about 4:00. Segment 6 shows the mock label, the four figures from `docs/evidence/bench/report.json` and the limitation in the caption.

Output in `demo-out/` (gitignored, never committed):

- `ask-ai-demo.webm`: the recording.
- `ask-ai-demo.mp4`: only when `ffmpeg` is on PATH.
- `chapters.md`: the start time of each segment.

The command prints the measured length and fails when it is outside 2:00 to 5:00. It reads the length with `ffprobe` when available, otherwise from the recorder's clock.

Optional voiceover: `ASK_AI_DEMO_VOICE=1 npm run demo:record` narrates each caption with macOS `say` and muxes it into the mp4. It needs `say` and `ffmpeg`, is off by default and is not used in CI. CI runs `npm run demo:record -- --smoke` (segment 1 only, no length check).

Divergence check: `DEMO_MUTATE=prompt npm run demo:record` (also `marker`, `count`) alters one step. The run exits non-zero and names the step as `DEMO STEP <id>`. Ctrl-C stops the run and the demo server it started.

## Mock tags

The tag before the colon (for example e2e-j2-vague:) is a fixture of the mock provider only. It is not a routing path for a live planner, and the same text without the tag is not expected to reproduce these results.

## Timing

| Demo time | Show | Journey |
| --- | --- | --- |
| 0:00–0:30 | Create a contact and verify the stored record. | J1 |
| 0:30–1:00 | Interpret an indirect follow-up goal and resolve missing scope. | J2 |
| 1:00–2:10 | Run J4 across at least three modules. Show exclusions, confirmation and results. | J4 |
| 2:10–2:45 | Apply J5 and verify the intended tasks changed once. | J5 |
| 2:45–3:15 | Resolve an ambiguous contact or recover from a tool failure. | J7 |
| 3:15–4:00 | Compare latency, cost and quality with the baseline. Show one limitation. | Benchmark |

## Segment 1 (0:00–0:30): create a contact (J1)

Seed state: no contact with the email dana.e2e@example.test. Open a new chat.

<!-- demo:step s1.create -->
```
Create a contact named Dana Cole, dana.e2e@example.test
```

Expected screen: one step card "Create contact" marked "Done · verified by a separate read", and the reply "Verified by a separate read." Exactly one stored contact has that email. Reload the page: the history stays.

Say: one write step. The card says the record was verified by a separate read, and the store holds exactly one such contact.

## Segment 2 (0:30–1:00): indirect goal and missing scope (J2)

Seed state: the normal seed. Open a new chat.

<!-- demo:step s2.vague -->
```
e2e-j2-vague: I keep forgetting to search my leads and follow up with them.
```

Expected screen: the question "Which leads should I follow up with, and when should the tasks be due?" and no step card. No row changed.

Say: the goal is indirect. The assistant asks one question about scope and writes nothing.

<!-- demo:step s2.answer -->
```
e2e-j2-answer: Search the leads created last week that went quiet for 3 days.
```

Expected screen: the reply "found 7 results". No row changed.

Say: with the scope given, the assistant proposes the audience as a read. Nothing is written yet.

## Segment 3 (1:00–2:10): multi-module run with confirmation (J4)

Seed state: the normal seed. Open a new chat.

<!-- demo:step s3.look -->
```
e2e-j4-look: Look at last week's leads and the team workload of the sales reps.
```

Expected screen: two step cards, one for the leads and one for the rep workload.

Say: two read steps from two modules: the leads and the rep workload.

<!-- demo:step s3.assign-preview -->
```
e2e-j4-assign: Assign last week's leads that have not replied and have no booking to available reps, and create follow-up tasks.
```

Expected screen: a confirmation card that says "7 records will change" and lists the exclusions. Show them. No row changed.

Say: the write is a preview. The card lists the 7 eligible leads and the exclusions. Do not approve this card: the next segment revises it.

## Segment 4 (2:10–2:45): refine the plan (J5)

Seed state: continue in the same chat.

<!-- demo:step s4.exclude -->
```
e2e-j5-first: Assign last week's leads that have not replied to available reps and create tasks, but not lead-j4-never-1.
```

Expected screen: a new confirmation card with "6 records will change". No row changed.

Say: the user drops one lead. A new card shows 6 records.

<!-- demo:step s4.revise -->
```
e2e-j5-due: Make the tasks due tomorrow.
```

Expected screen: a revised card that still says "6 records will change". No row changed.

Say: the follow-up changes only the due date. The earlier exclusion stays.

<!-- demo:step s4.stale -->
Click Approve on the first (oldest) card.

Expected screen: "Nothing was changed". No row changed. The browser console shows one 409 for this click. That is the refusal and it is expected.

Say: the first card is stale. Approving it is refused and changes nothing.

<!-- demo:step s4.approve -->
Click Approve on the last (revised) card.

Expected screen: the results table and no Approve button. Stored state: six tasks, one per kept lead, due 2026-01-06, owner equal to the lead owner, and no task for lead-j4-never-1.

Say: approve the revised card. Six tasks exist, one per kept lead, due 2026-01-06, and none for the excluded lead.

## Segment 5 (2:45–3:15): ambiguous contact (J7)

Seed state: two contacts named Sarah (Chen and Okafor). Open a new chat. The tool-failure variant is covered by `e2e/recovery.spec.ts` and is not part of this path.

<!-- demo:step s5.ambiguous -->
```
e2e-j7-ambiguous: Search contacts for Sarah, then assign contact owner u-rep-eli to her
```

Expected screen: choice buttons "Chen" and "Okafor". No row changed.

Say: two contacts match. The assistant asks which one and writes nothing before the choice.

<!-- demo:step s5.choose -->
Click "Okafor".

Expected screen: the step finishes. Stored state: contact-sarah-okafor has owner u-rep-eli. The Chen record is unchanged.

Say: choose Okafor. Only that contact changes owner. The other Sarah is unchanged.

## Segment 6 (3:15–4:00): baseline comparison and one limitation (Benchmark)

Open http://127.0.0.1:3200/#/benchmarks. The Mock tab carries the label "MOCK-LLM CHECK, NOT A LIVE BENCHMARK"; the Live tab lists the committed live runs. `demo:check` asserts the label and the latency, spend and quality tables.

The figures below come from `docs/evidence/bench/report.json` (command `npm run bench -- --provider mock --out docs/evidence/bench --publish`, human-readable copy in `docs/evidence/bench/report.md`). They are mock-provider figures. Live runs are on the page's Live tab and in `docs/evidence/bench-live/` (see [BENCHMARKS.md](BENCHMARKS.md#live-results-gemini-38-flash)). Tokens are character-based estimates and cost is an estimate, not billing. `server/test/demo/doc.spec.ts` compares each value with the report.

| Measure | Value (baseline, then improved) |
| --- | --- |
| Input tokens, relative change | `-36.3%` |
| Cost per successful task | `$0.007356 to $0.004882` |
| Task success | `100.0% to 100.0%` |
| Direct first useful response p50 / p95 ms | `5.0 / 7.0 ms to 10.0 / 12.0 ms` |

Limitation to show: the improved path is slower on mock compute and equal on task success to the baseline. The report adds: "This report has no live figures. Live runs are in docs/evidence/bench-live/ and on the Live tab of the Benchmarks page." Do not call any figure on the Mock tab a live latency, cost or quality result.

## Recording checklist

- [x] `npm run build` is current. `npm run demo:check` passed on this commit. (`demo:record` checks the build exists and replays the same steps.)
- [x] Reset, server start and a clean Chromium window at 1280×800: done by `npm run demo:record`.
- [x] Segments run in order, one take, no manual database edits: done by `npm run demo:record`.
- [x] The benchmark slide shows the mock label and the limitation: `demo:record` asserts both in the caption.
- [x] No terminal, tab or file shows a secret or a `.env` file: the video shows only the app and the caption bar, and the run uses the mock provider with no key.
- [x] Recording length is between 2:00 and 5:00: `demo:record` prints it and fails outside the range. Measured on the reference run: 4:15 (255 s, `ffprobe`, mock provider).
- [ ] Figures in segment 6 still match `docs/evidence/bench/report.json` (`doc.spec.ts` is green).

## Troubleshooting

- A step shows a different screen: run `npm run demo:check`. It names the first diverging step as `DEMO STEP <id>`.
- The Sarah choice shows a third Sarah: the data dir was not fresh. Run `npm run demo:reset`.
- `demo:reset` refuses a path: set `ASK_AI_DEMO_DIR` to `./data/demo` or leave it unset.
