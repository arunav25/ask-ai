import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const external = process.env.BASE_URL
const port = Number(process.env.E2E_PORT ?? 3987)
const baseURL = external ?? `http://127.0.0.1:${port}`

if (!external && !existsSync(join(__dirname, 'server/dist/main.js'))) {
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
  reporter: [['list']],
  use: { baseURL },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: external
    ? undefined
    : {
        command: 'node server/dist/main.js',
        url: `${baseURL}/health`,
        reuseExistingServer: false,
        timeout: 30_000,
        env: {
          PORT: String(port),
          HOST: '127.0.0.1',
          ASK_AI_LLM_PROVIDER: 'mock',
          ASK_AI_DATA_DIR: dataDir,
          // Deterministic planner fixtures for the J1 browser tests. Other messages are echoed.
          ASK_AI_MOCK_SCRIPT: join(__dirname, 'server/test/agent/fixtures/e2e-script.json'),
          LOG_LEVEL: 'warn',
        },
      },
})
