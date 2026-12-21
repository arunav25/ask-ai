# Chat UI, streaming and recovery

The Vue chat is the main interface. It shows a conversation list, stored history with run details, live step progress, result tables, clarification buttons, the confirmation card, and retry controls. It works by keyboard and at phone and desktop widths.

## Streamed turns

`POST /api/chat/stream` takes `{message, conversationId?, turnId}`. `turnId` is a UUID that the browser makes for each send. The response is `text/event-stream`. Each frame is `id: <seq>`, `event: <type>`, `data: <json>`.

| Event | When |
| --- | --- |
| `turn_started` | The user message is stored. Has `turnId`, `conversationId`, `userMessage`. |
| `phase` | `planning`, then `executing` (only when the plan has steps). |
| `step` | A step started (`status: running`) and finished (final status, outcome, verified, reason). |
| `confirmation_required` | The plan is held. The card facts are sent without a token. |
| `done` | The answer is stored. Has `assistantMessage`, the public `run` and `latencyMs`. |
| `error` | Only `code`, `message`, `retryable`. `retryable` is true only for model failures. |

Events come from the executor. They never carry model reasoning, step arguments, step output or the approval token. The token comes only from `GET /api/conversations/:id/confirmation`.

## Safe retry and resume

- The same `turnId` is idempotent. A finished turn is replayed from storage with no model call and no handler call. A running turn is attached to. A turn that failed before any plan existed (model failure) is run again with its stored user message, so there is no second user message.
- A turn that fails after the plan was made is stored as `interrupted` and is never planned again. The same happens to a turn that was running when the server stopped. The UI shows "Check the result", which only reads.
- A dropped stream is resumed with `GET /api/turns/:turnId/events?after=<last seq>` (also reads `Last-Event-ID`). The browser tries three times, then offers "Check the result" (`GET /api/turns/:turnId`).
- The turn keeps running when the browser disconnects. Writes use the existing executor idempotency keys.
- A turn id used with a different message or conversation returns 409 `turn_conflict`.

Approve and decline still use the JSON routes and are idempotent through the confirmation token and state.

## Tests

`npm run test:e2e` runs Playwright at 1280x800 (`desktop`) and 375x667 (`mobile`), with axe checks. Run `npm run build` first. Install the browser once with `npx playwright install chromium`.

Servers:
- Without `BASE_URL`, the config seeds a temporary data dir and starts `server/dist/e2e/main.js` on port 3987 with the mock provider and the planner scripts `server/test/agent/fixtures/e2e-*.json`.
- With `BASE_URL`, the config starts nothing. Specs that need the test-only routes (state reads, fault hooks) skip with a visible `@local` note when the server has no `/__e2e/ping`.

The e2e server is the normal server plus test-only parts. It refuses to start unless `ASK_AI_E2E_FAULTS=1` and `NODE_ENV` is not `production`.
- Fault hook: a POST with header `x-e2e-drop-after: N` has its stream cut before event N.
- Clock: it starts at the seed date (2026-01-05) and then follows real time, so "last week" and "15 days overdue" match the seed data.
- State routes: `GET /__e2e/state/:entity` (tasks, contacts, leads, emails, invoices, appointments; fixed columns and filters, read only), `GET /__e2e/hash` (hash and row count of every business table) and `GET /__e2e/ping`.

Every test runs a guard (`e2e/fixtures.ts`). It fails the test on a console error, a page error, a failed request or an `/api` response with status 400 or higher. A test that causes one on purpose names it with `allowConsole` or `allowFailure`. `e2e/network-guard.spec.ts` proves the guard works. Lint bans `waitForTimeout` and timers in `e2e/`.

Failures keep a screenshot and a trace in `test-results/`, and an HTML report in `playwright-report/`. Open a trace with `npx playwright show-trace <trace.zip>`. CI uploads both.

Mutating journeys (J2 to J6, and J7 with a choice) change seed records, so each runs once per data dir. J5 and J4 share one file because they plan over the same leads: J5 only previews and declines, then J4 approves.

## Recovery controls

A run card shows exact counts (done, failed, not run, pending, stopped). A failed step lists its reason. Failure groups say what to do next. "Retry failed (n)" is a button, shown only when the server marks steps retryable, and disabled while it works. An unconfirmed change is called out in text. See [RECOVERY.md](RECOVERY.md).

## Layout and reading

- The sidebar is a fixed column. Long conversation titles end in an ellipsis inside it, the full title shows on hover (the button's `title`), and screen readers get it in full because only the display is cut.
- Messages are bubbles: the user's on the right, Ask AI's on the left with a label. Only the display changes; the stored text is the server's text.
- An assistant reply is split for reading (`web/src/formatReply.ts`): the first line is the headline, lines that start with `- ` become a list, and record ids (such as `lead-j4-edge-start`) show as small code chips. User messages are shown as typed.
- A run card shows each step's status as a text label in a coloured pill, with a mark that is decoration only. A list of more than six steps shows the first four and a "Show all n steps" button (`aria-expanded`), so the approval card and its buttons stay in view. Folded steps stay in the page.
- Colours, radius and shadow are CSS variables at the top of `web/src/styles.css`. Unit tests: `web/test/formatReply.spec.ts`, `web/test/ConversationList.spec.ts`.

The page itself never scrolls: it fills the viewport and only the chat log scrolls. The log is `position: relative`, so the absolutely positioned screen-reader labels inside run cards stay in it instead of stretching the page. The layout browser test checks both page axes.
