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

`npm run test:e2e` runs Playwright at 1280x800 (`desktop`) and 375x667 (`mobile`), with axe checks and a console-error guard. The e2e server is `server/dist/e2e/main.js`. It adds one fault hook: a POST with header `x-e2e-drop-after: N` has its stream cut before event N. It refuses to start unless `ASK_AI_E2E_FAULTS=1` and `NODE_ENV` is not `production`.

## Recovery controls

A run card shows exact counts (done, failed, not run, pending, stopped). A failed step lists its reason. Failure groups say what to do next. "Retry failed (n)" is a button, shown only when the server marks steps retryable, and disabled while it works. An unconfirmed change is called out in text. See [RECOVERY.md](RECOVERY.md).
