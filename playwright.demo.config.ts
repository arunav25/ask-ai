import { join } from 'node:path'
import { defineConfig } from '@playwright/test'
import { e2eServerEnv } from './scripts/demo/env.mjs'

// Used by `npm run demo:check`, which passes the temp data dir and port. Mock provider only.
const port = Number(process.env.ASK_AI_DEMO_PORT ?? 3200)
const dataDir = process.env.ASK_AI_DEMO_DIR
if (!dataDir) throw new Error('Run this through "npm run demo:check", which sets ASK_AI_DEMO_DIR to a seeded temp dir.')

export default defineConfig({
  testDir: 'e2e/demo',
  workers: 1,
  retries: 0,
  outputDir: join('test-results', 'demo'),
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'off', screenshot: 'off', video: 'off', browserName: 'chromium', viewport: { width: 1280, height: 800 } },
  webServer: {
    command: 'node server/dist/e2e/main.js',
    url: `http://127.0.0.1:${port}/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: e2eServerEnv({ port, dataDir }),
  },
})
