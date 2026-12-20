import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const external = process.env.BASE_URL
const port = Number(process.env.E2E_PORT ?? 3987)
const baseURL = external ?? `http://127.0.0.1:${port}`

if (!external && !existsSync(join(__dirname, 'server/dist/e2e/main.js'))) {
  throw new Error('server/dist is missing. Run "npm run build" before "npm run test:e2e".')
}

// The e2e server needs seeded users and contacts. This runs once, before the server starts.
const dataDir = mkdtempSync(join(tmpdir(), 'askai-e2e-'))
if (!external && existsSync(join(__dirname, 'server/dist/cli/seed.js'))) {
  execFileSync('node', ['server/dist/cli/seed.js'], { cwd: __dirname, env: { ...process.env, ASK_AI_DATA_DIR: dataDir }, stdio: 'ignore' })
}

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: 'test-results',
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  // Failures keep a screenshot and a trace. Passing tests keep nothing.
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off' },
  projects: [
    // Desktop runs every spec. Mobile runs the UI specs that do not change shared seed records.
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
    {
      name: 'mobile',
      use: { browserName: 'chromium', viewport: { width: 375, height: 667 }, hasTouch: true },
      testMatch: ['persistence.spec.ts', 'empty-states.spec.ts', 'loading.spec.ts', 'network-guard.spec.ts', 'chat-stream.spec.ts', 'retry.spec.ts', 'history.spec.ts', 'keyboard.spec.ts', 'a11y.spec.ts', 'layout.spec.ts', 'decline.spec.ts', 'recovery.spec.ts'],
    },
  ],
  webServer: external
    ? undefined
    : {
        command: 'node server/dist/e2e/main.js',
        url: `${baseURL}/health`,
        reuseExistingServer: false,
        timeout: 30_000,
        env: {
          PORT: String(port),
          HOST: '127.0.0.1',
          ASK_AI_LLM_PROVIDER: 'mock',
          ASK_AI_E2E_FAULTS: '1',
          ASK_AI_DATA_DIR: dataDir,
          // Deterministic planner fixtures for the J1 browser tests. Other messages are echoed.
          ASK_AI_MOCK_SCRIPT: ['e2e-script', 'e2e-j2', 'e2e-j3', 'e2e-j4', 'e2e-j5', 'e2e-j6', 'e2e-j7', 'e2e-ui'].map((f) => join(__dirname, `server/test/agent/fixtures/${f}.json`)).join(','),
          ASK_AI_RETRY_BACKOFF_MS: '0',
          LOG_LEVEL: 'warn',
        },
      },
})
