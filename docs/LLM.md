# LLM adapter

One interface serves two providers. `ASK_AI_LLM_PROVIDER=mock` is the default for dev, test and CI. `anthropic` needs `ANTHROPIC_API_KEY`. Without it, startup fails with a config error that names the variable.

## Interface

`LlmClient.complete({ system, messages, tools | schema, maxTokens, timeoutMs, validate? })` returns `{ output, usage: { input, output, cacheRead, cacheWrite }, calls, latencyMs, costUsd }`. Output is text, schema-valid JSON or a tool call. The code is in `server/src/llm/`.

- `LlmProvider.attempt` is one raw call. The Anthropic provider and the mock implement it.
- `createLlmClient` (`resilience.ts`) adds the timeout per attempt, retries and repair. It reports every attempt to a sink.
- Errors are `LlmError` with a code: `timeout`, `rate_limited`, `provider_error`, `validation`, `permission`, `invalid_output`, `not_configured`, `aborted`.

## Retries, timeouts and repair

- Transient errors (429, 5xx, 529, connection errors, timeouts) retry with exponential backoff and full jitter. A timeout retries at most once.
- Validation (400, 404, 422), permission (401, 403) and abort errors are never retried.
- `RequestBudget` holds the retry and repair counts and the total time cap. Pass one budget to every call of a request so loops cannot multiply the caps.
- If `validate` returns issues, the model is asked once more (`ASK_AI_LLM_MAX_REPAIRS`). The prompt has issue codes and paths only. If the output is still invalid, the call fails with `invalid_output`.
- A structured Anthropic answer cut off by `max_tokens` fails at once with `invalid_output` and is not repaired.
- The SDK client is built with `maxRetries: 0`, so this layer is the only retry authority.

## Cost

`cost = input*inputRate + output*outputRate + cacheRead*cacheReadRate + cacheWrite*cacheWriteRate` (rates per million tokens), rounded once to integer micro-USD. Anthropic reports `input_tokens` without cache tokens, so the four buckets are disjoint and nothing is counted twice. Request cost is the sum of all attempts, failed ones included. A failed attempt without usage counts as zero tokens. Costs are estimates.

Pricing source: https://docs.claude.com/en/docs/about-claude/pricing. Recorded 2026-12-20 (`ASK_AI_PRICE_AS_OF`). The defaults (3, 15, 0.30 and 3.75 USD per million tokens for input, output, cache read and cache write) are the Sonnet-tier list rates. The automation that recorded them had no web access, so the page was not re-read for `claude-sonnet-5-5` that day. A human should confirm the rates and update the date before a benchmark. The ledger snapshots the rates, source and date in every record. Costs are estimates. The adapter sends no `temperature`, because some newer models reject it.

## Prompt caching

The system block is marked `cache_control: ephemeral`. With tools, the tools are sorted by name and the last one is marked, so the prefix is stable. Short prefixes may not be cached by the API. Then `cacheRead` is 0.

## Ledger

Tables `llm_attempts` and `llm_requests` in `askai.db` (migration 002). One row per attempt (kind first, retry or repair, tokens by bucket, micro-USD cost, latency, outcome, error code, pricing snapshot) and one summary per request. The summary is computed from the attempts. The ledger holds no prompts, outputs or keys. `npm run reset` deletes it with the database. Read it with `createLlmLedger(db, clock).listRequests({ since })` and `.totals()`.

## Tests

The mock takes a script (`mockScript.ts`): replies, tool calls, errors, hangs and latencies. Tests use `manualScheduler` as a fake clock. `server/test/setup/no-network.ts` blocks non-loopback `fetch`, `http`, `https`, `net` and `tls` in every test. The Anthropic path is tested with a fake client only. A live check needs a key and is left to a human.

## Planner

The agent calls `llm.complete` once per turn with `purpose: 'plan'`. The plan validator is the `validate` hook, so the existing bounded repair applies. See [AGENT.md](AGENT.md). The mock provider accepts a JSON fixture list through `ASK_AI_MOCK_SCRIPT` (tests and e2e only).
