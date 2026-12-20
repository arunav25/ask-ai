import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

// Used by `npm run demo:record`, which starts and stops the demo server itself. Mock provider only, loopback only.
const port = Number(process.env.ASK_AI_DEMO_PORT ?? 3200)

export default defineConfig({
  testDir: 'e2e/record',
  testMatch: '*.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 15 * 60_000,
  outputDir: join('test-results', 'record'),
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    actionTimeout: 15_000,
    trace: 'off',
    screenshot: 'off',
    video: { mode: 'on', size: { width: 1280, height: 800 } },
    browserName: 'chromium',
    viewport: { width: 1280, height: 800 },
  },
})
