# Run settings not recorded in the report

The report header records CLI flags, not environment. This run differs from `gemini-3.8-flash-68` only in:

- `GEMINI_THINKING_LEVEL=low`

Shared by all three live runs: `GEMINI_MODEL` as named in the folder, `ASK_AI_LLM_TIMEOUT_MS=60000`, `ASK_AI_LLM_TOTAL_TIMEOUT_MS=180000`, the rest of the configuration at its defaults or the values in `.env.example`.
