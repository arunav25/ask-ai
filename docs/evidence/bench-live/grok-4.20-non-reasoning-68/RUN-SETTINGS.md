# Run settings not recorded in the report

The report header records CLI flags, not environment. The report says provider `openai`; the requests went to xAI:

- `OPENAI_BASE_URL=https://api.x.ai/v1`
- `OPENAI_MODEL=grok-4.20-0309-non-reasoning`
- Prices from https://docs.x.ai/developers/pricing, 2026-12-22: input $1.25, cached input $0.20, output $2.50 per million tokens

Shared with the Gemini runs: `ASK_AI_LLM_TIMEOUT_MS=60000`, `ASK_AI_LLM_TOTAL_TIMEOUT_MS=180000`, the same 68 scenario ids, concurrency 4, `--max-rpm 40`.
