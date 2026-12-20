// Shared by playwright.config.ts, playwright.demo.config.ts and the demo scripts, so the fixture list cannot drift.
import { join } from 'node:path'

/** npm scripts and Playwright both run from the repository root. */
export const ROOT = process.cwd()

export const MOCK_FIXTURES = ['e2e-script', 'e2e-j2', 'e2e-j3', 'e2e-j4', 'e2e-j5', 'e2e-j6', 'e2e-j7', 'e2e-ui']

/** Environment of the scripted e2e server: mock provider, fault hooks, loopback only. */
export function e2eServerEnv({ port, dataDir }) {
  return {
    PORT: String(port),
    HOST: '127.0.0.1',
    ASK_AI_LLM_PROVIDER: 'mock',
    ASK_AI_E2E_FAULTS: '1',
    ASK_AI_DATA_DIR: dataDir,
    ASK_AI_MOCK_SCRIPT: MOCK_FIXTURES.map((f) => join(ROOT, `server/test/agent/fixtures/${f}.json`)).join(','),
    ASK_AI_RETRY_BACKOFF_MS: '0',
    LOG_LEVEL: 'warn',
  }
}
